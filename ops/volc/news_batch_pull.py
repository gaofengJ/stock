#!/usr/bin/python3
"""Discover trusted GitHub news archives, commit their articles, then update the live snapshot."""
import argparse
import datetime as dt
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

sys.path.insert(0, '/usr/local/lib/stock-news')
from bloomberg_relay import MAX_BYTES, MAX_AGE, validate_feed as validate_bloomberg
from sina_relay import validate_feed as validate_sina
from feed_receiver import receive

REPO = 'gaofengJ/stock'
WORKFLOW = '.github/workflows/bloomberg-news.yml'
API = f'https://api.github.com/repos/{REPO}/actions'
NAME = re.compile(r'stock-news-batch-v1-(bloomberg|sina|translation)-[1-9][0-9]*')
COMPOSE = ['docker', 'compose', '--env-file', '/opt/stock/deploy/release.env',
           '-f', '/opt/stock/deploy/compose.app.yaml', 'exec', '-T']
LIVE = Path('/srv/stock/news')
ZIP_LIMIT = MAX_BYTES + 65536


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def api(path):
    request = urllib.request.Request(API + path, headers={
        'Authorization': 'Bearer ' + os.environ['NEWS_DISPATCH_TOKEN'],
        'User-Agent': 'stock-news-batch-reader', 'Accept': 'application/vnd.github+json'})
    return urllib.request.build_opener(NoRedirect).open(request, timeout=15)


def metadata(path):
    with api(path) as response:
        return json.load(response)


def stamp(value):
    return dt.datetime.fromisoformat(value.replace('Z', '+00:00'))


def discover(db, now):
    # Rescan the retention window hourly to pick up reruns, out-of-order listings and pagination races.
    last, full = db.execute('SELECT checked,full_scan FROM scan').fetchone()
    full_scan = now - full >= 3600
    if last and now - last >= 7 * 86400:
        print('<3>NEWS_BATCH_ALERT discovery offline beyond artifact retention', flush=True)
    cutoff = now - 7 * 86400 if full_scan else last - 900
    page = 1
    while True:
        rows = metadata(f'/artifacts?per_page=100&page={page}')['artifacts']
        for item in rows:
            match = NAME.fullmatch(item['name'])
            run = item.get('workflow_run') or {}
            if (not match or run.get('head_branch') != 'master' or
                    run.get('head_repository_id') != run.get('repository_id') or
                    stamp(item['created_at']).timestamp() < cutoff):
                continue
            db.execute('INSERT OR IGNORE INTO batches(id,run,kind,created,digest) VALUES(?,?,?,?,?)',
                       (item['id'], run['id'], match[1], item['created_at'], item['digest']))
        db.commit()
        # GitHub's repository-wide listing is not strictly ordered by creation time.
        # Only incremental scans stop early; reconciliation traverses every page.
        if len(rows) < 100 or (not full_scan and
                              max(stamp(x['created_at']).timestamp() for x in rows) < cutoff):
            break
        page += 1
    db.execute('UPDATE scan SET checked=?,full_scan=?', (now, now if full_scan else full))
    db.commit()


def trusted(run):
    return (run['path'] == WORKFLOW and run['head_branch'] == 'master' and
            run['event'] in ('schedule', 'workflow_dispatch') and
            run['head_repository']['full_name'] == REPO and run['repository']['full_name'] == REPO)


def download(artifact, digest, source):
    try:
        with api(f'/artifacts/{artifact}/zip'):
            raise ValueError('Missing GitHub download redirect')
    except urllib.error.HTTPError as e:
        if e.code != 302:
            raise
        location = e.headers['Location']
    if urllib.parse.urlsplit(location).scheme != 'https':
        raise ValueError('Invalid artifact download URL')
    # Signed storage URLs are fetched without forwarding the GitHub credential.
    with urllib.request.urlopen(location, timeout=30) as response:
        archive = response.read(ZIP_LIMIT + 1)
    if len(archive) > ZIP_LIMIT or 'sha256:' + hashlib.sha256(archive).hexdigest() != digest:
        raise ValueError('Invalid archive size or digest')
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        files = z.infolist()
        if len(files) != 1 or files[0].filename != source + '.json' or files[0].file_size > MAX_BYTES:
            raise ValueError('Unexpected archive members')
        return z.read(files[0])


def apply(row, raw, shadow):
    artifact, run, kind, created, digest = row
    source = 'sina' if kind == 'sina' else 'bloomberg'
    validate = validate_sina if source == 'sina' else validate_bloomberg
    # Validate the historical feed relative to GitHub's trusted archive timestamp.
    feed = validate(json.loads(raw), now=stamp(created))
    command = COMPOSE + (['-e', 'DB_DATABASE=stock_news_batch_rehearsal'] if shadow else [])
    script = Path(__file__).with_name('news_batch_import.cjs').read_text()
    payload = dict(artifact=artifact, run=run, source=source, digest=digest.removeprefix('sha256:'), feed=feed)
    result = subprocess.run(command + ['back', 'node', '-e', script], input=json.dumps(payload).encode(),
                            stdout=subprocess.PIPE, check=True, timeout=90)
    receipt = json.loads(result.stdout.decode().splitlines()[-1])
    expected = sorted({hashlib.sha256(x['id'].encode()).hexdigest() for x in feed['items']})
    if receipt['keyHash'] != hashlib.sha256('\n'.join(expected).encode()).hexdigest():
        raise ValueError('Database identity set differs from archive')
    if not shadow and dt.datetime.now(dt.timezone.utc) - stamp(feed['generated_at']) <= MAX_AGE:
        target = LIVE / (source + '.json')
        if not target.exists() or json.loads(target.read_bytes())['generated_at'] <= feed['generated_at']:
            try:
                receive(f'news publish {source} {hashlib.sha256(raw).hexdigest()}', io.BytesIO(raw))
            except ValueError as error:
                if str(error) != 'Refusing to replace a newer feed':
                    raise
    print('NEWS_BATCH_COMMITTED', artifact, kind, json.dumps(receipt), flush=True)


def process(db, shadow, replay=False):
    runs = {}
    errors = 0
    failed = set()
    for row in db.execute('SELECT id,run,kind,created,digest FROM batches WHERE status=? ORDER BY created,id',
                          ('done' if replay else 'pending',)).fetchall():
        artifact, run, kind, created, digest = row
        source = 'sina' if kind == 'sina' else 'bloomberg'
        try:
            raw = db.execute('SELECT raw FROM batches WHERE id=?', (artifact,)).fetchone()[0]
            if raw is None:
                if run not in runs:
                    runs[run] = trusted(metadata(f'/runs/{run}'))
                if not runs[run]:
                    db.execute("UPDATE batches SET status='ignored' WHERE id=?", (artifact,))
                    db.commit()
                    continue
                raw = download(artifact, digest, source)
                db.execute('UPDATE batches SET raw=? WHERE id=?', (raw, artifact))
                db.commit()
            # Persist later archives even while an earlier import awaits recovery.
            if source in failed:
                continue
            apply(row, raw, shadow)
            db.execute("UPDATE batches SET status='done' WHERE id=?", (artifact,))
            db.commit()
        except Exception as error:
            failed.add(source)
            errors += 1
            # A signed download URL may be present in a network exception; never log it.
            print('NEWS_BATCH_RETRY', artifact, kind, type(error).__name__, getattr(error, 'code', ''), flush=True)
    for source, oldest in db.execute("""SELECT CASE WHEN kind='sina' THEN 'sina' ELSE 'bloomberg' END, MIN(created)
                                       FROM batches WHERE status='pending' GROUP BY 1"""):
        if time.time() - stamp(oldest).timestamp() > 900:
            print('<3>NEWS_BATCH_ALERT oldest uncommitted batch', source, oldest, flush=True)
    if errors:
        raise RuntimeError('Uncommitted batches retained for retry')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--shadow', action='store_true')
    parser.add_argument('--discover-only', action='store_true')
    parser.add_argument('--replay', action='store_true')
    args = parser.parse_args()
    if args.replay and not args.shadow:
        parser.error('Forced replay is only available in rehearsal')
    if not args.shadow and not all(Path(p).is_file() for p in
                                  ('/etc/stock/production.enabled', '/etc/stock-news-delivery.enabled')):
        raise RuntimeError('News publication is disabled')
    state = Path('/srv/stock/state/news-batch-' + ('rehearsal' if args.shadow else 'pull'))
    state.mkdir(mode=0o700, exist_ok=True)
    with (state / 'worker.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with sqlite3.connect(state / 'queue.sqlite') as db:
            db.executescript("""CREATE TABLE IF NOT EXISTS scan(checked REAL,full_scan REAL);
              INSERT INTO scan SELECT 0,0 WHERE NOT EXISTS(SELECT 1 FROM scan);
              CREATE TABLE IF NOT EXISTS batches(id INTEGER PRIMARY KEY,run INTEGER,kind TEXT,created TEXT,
                digest TEXT NOT NULL,raw BLOB,status TEXT NOT NULL DEFAULT 'pending');""")
            try:
                discover(db, time.time())
            finally:
                if not args.discover_only:
                    process(db, args.shadow, args.replay)
            db.execute("""DELETE FROM batches WHERE status IN ('ignored','done')
                          AND julianday(created) < julianday('now','-8 days')""")

if __name__ == '__main__':
    main()

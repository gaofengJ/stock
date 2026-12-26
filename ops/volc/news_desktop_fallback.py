"""Per-user emergency relay. Use the existing admin connection and production receiver."""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent
SOURCES = ('bloomberg', 'sina')
SSH = Path(os.environ.get('SystemRoot', 'C:/Windows')) / 'System32/OpenSSH/ssh.exe'
STATUS = ROOT / 'status.json'

# Read the server clock and snapshots together. On a race, prefer the normal
# relay. Only the original receiver can publish, under its existing account.
REMOTE = """
import datetime as dt, json, sys
from pathlib import Path
sys.path.insert(0, '/usr/local/lib/stock-news')
import feed_receiver

def due(source):
    path = Path('/srv/stock/news') / (source + '.json')
    if not path.is_file():
        return True
    with path.open('rb') as f:
        raw = f.read(feed_receiver.MAX_BYTES + 1)
    if len(raw) > feed_receiver.MAX_BYTES:
        raise ValueError('Oversized snapshot')
    stamp = dt.datetime.strptime(json.loads(raw)['generated_at'], '%Y-%m-%dT%H:%M:%SZ')
    age = (dt.datetime.now(dt.timezone.utc).replace(tzinfo=None) - stamp).total_seconds()
    if age < -300:
        raise ValueError('Future snapshot')
    return age > 600

def status(source):
    try:
        return 'due' if due(source) else 'fresh'
    except (ValueError, KeyError, TypeError, OSError):
        return 'unreadable'

if len(sys.argv) == 1:
    print(json.dumps({s:status(s) for s in ('bloomberg','sina')}))
else:
    source, digest = sys.argv[1:]
    if source not in ('bloomberg','sina'):
        raise ValueError('Unknown source')
    if not due(source):
        print('{"state":"primary-restored"}')
    else:
        receipt = feed_receiver.receive('news publish '+source+' '+digest, sys.stdin.buffer)
        print(json.dumps(receipt))
"""


def server(*args, raw=b''):
    command = shlex.join(['sudo', '-n', '-u', 'stock-deploy', '/usr/bin/python3',
                          '-I', '-B', '-c', REMOTE, *args])
    checks = ' && '.join('sudo -n test -f ' + flag for flag in (
        '/etc/stock/production.enabled', '/etc/stock/news-delivery-ready',
        '/etc/stock-news-delivery.enabled'))
    proc = subprocess.run(
        [str(SSH), '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
         '-o', 'ConnectTimeout=8', 'stock-production-admin', checks + ' && ' + command],
        input=raw, capture_output=True, check=True, timeout=25,
        creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    return json.loads(proc.stdout)


def use_system_proxy():
    # Task Scheduler can inherit NO_PROXY alone. urllib then ignores Windows'
    # enabled per-user proxy. Restore only a credential-free loopback setting.
    if sys.platform != 'win32' or 'https' in urllib.request.getproxies():
        return
    proxy = urllib.request.getproxies_registry().get('https', '')
    endpoint = urllib.parse.urlsplit(proxy)
    if (endpoint.scheme == 'http' and endpoint.hostname in ('127.0.0.1', '::1', 'localhost')
            and endpoint.port and endpoint.username is None and endpoint.password is None):
        os.environ['HTTPS_PROXY'] = proxy


def deliver(name, collector):
    use_system_proxy()
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp) / (name + '.json')
        collector.collect(path)
        raw = path.read_bytes()
    data = collector.validate_feed(json.loads(raw))
    digest = hashlib.sha256(raw).hexdigest()
    receipt = server(name, digest, raw=raw)
    if receipt.get('state') == 'primary-restored':
        return {'state': 'primary-restored'}
    if (receipt.get('source') != name or receipt.get('published') is not True
            or receipt.get('sha256') != digest
            or receipt.get('generatedAt') != data['generated_at']
            or receipt.get('items') != len(data['items'])):
        raise ValueError('Unverified receipt')
    return {'state': 'published', 'lastPublished': data['generated_at'],
            'lastCount': len(data['items'])}


def run(collectors, previous):
    results = {}
    try:
        current = server()
    except Exception:
        current = {}
    for name in SOURCES:
        before = previous.get(name, {})
        result = {k: before[k] for k in ('lastPublished', 'lastCount') if k in before}
        try:
            if current.get(name) == 'fresh':
                result['state'] = 'fresh'
            elif current.get(name) == 'due':
                result.update(deliver(name, collectors[name]))
            else:
                result['state'] = 'status-unavailable'
        except Exception as error:
            # Never log command lines, source payloads or connection diagnostics.
            result.update(state='failed', error=type(error).__name__)
        results[name] = result
    results['checkedAt'] = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
    return results


def main():
    sys.path.insert(0, str(ROOT))
    import bloomberg_relay
    import sina_relay
    try:
        previous = json.loads(STATUS.read_bytes())
    except (OSError, ValueError):
        previous = {}
    results = run({'bloomberg': bloomberg_relay, 'sina': sina_relay}, previous)
    tmp = STATUS.with_suffix('.tmp')
    tmp.write_text(json.dumps(results, indent=2), encoding='utf-8')
    tmp.replace(STATUS)
    return int(any(results[name]['state'] in ('failed', 'status-unavailable') for name in SOURCES))


if __name__ == '__main__':
    raise SystemExit(main())

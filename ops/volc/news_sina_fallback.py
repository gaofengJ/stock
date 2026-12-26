#!/usr/bin/python3
"""Collect the public Sina feed locally only if the normal relay is late."""
import datetime as dt
import hashlib
import io
import json
from pathlib import Path
import tempfile

import sina_relay

ROOT = Path('/srv/stock/news')
ENABLED = Path('/etc/stock-news-delivery.enabled')
GRACE = dt.timedelta(minutes=4)


def recent(path, now):
    if not path.is_file():
        return False
    with path.open('rb') as src:
        raw = src.read(sina_relay.MAX_BYTES + 1)
    if len(raw) > sina_relay.MAX_BYTES:
        raise ValueError('Oversized Sina snapshot')
    generated = dt.datetime.strptime(
        json.loads(raw)['generated_at'], '%Y-%m-%dT%H:%M:%SZ'
    ).replace(tzinfo=dt.timezone.utc)
    if generated > now + dt.timedelta(minutes=5):
        raise ValueError('Future Sina snapshot')
    return now - generated < GRACE


def refresh(receive, root=ROOT, enabled=ENABLED):
    if not enabled.is_file():
        return 'disabled'
    path = root / 'sina.json'
    if recent(path, sina_relay.utc_now()):
        return 'fresh'
    with tempfile.TemporaryDirectory() as temp:
        output = Path(temp) / 'sina.json'
        sina_relay.collect(output)
        raw = output.read_bytes()
    # A primary delivery during the fetch takes precedence. The receiver also
    # checks the enable flag and snapshot ordering under normal delivery rules.
    if recent(path, sina_relay.utc_now()):
        return 'primary-restored'
    digest = hashlib.sha256(raw).hexdigest()
    receipt = receive('news publish sina ' + digest, io.BytesIO(raw), root, enabled)
    if not receipt['published'] or receipt['sha256'] != digest:
        raise ValueError('Invalid Sina receipt')
    return 'published'


if __name__ == '__main__':
    from feed_receiver import receive
    print('NEWS_FALLBACK source=sina state=' + refresh(receive))

import datetime as dt
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

import news_sina_fallback as task


class FallbackTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.enabled = self.root / 'enabled'
        self.enabled.touch()
        self.file = self.root / 'sina.json'
        self.now = dt.datetime(2026, 12, 26, 12, tzinfo=dt.timezone.utc)
        self.publish = Mock()
        self.fetch = Mock()
        for name, obj in [('utc_now', Mock(return_value=self.now)), ('collect', self.fetch)]:
            p = patch.object(task.sina_relay, name, obj)
            p.start()
            self.addCleanup(p.stop)

    def snapshot(self, age):
        stamp = self.now - dt.timedelta(seconds=age)
        self.file.write_text(json.dumps({'generated_at': task.sina_relay.iso_date(stamp)}))

    def run_task(self):
        return task.refresh(self.publish, self.root, self.enabled)

    def test_disabled_or_fresh_skips_collection(self):
        self.snapshot(239)
        self.assertEqual(self.run_task(), 'fresh')
        self.enabled.unlink()
        self.snapshot(5000)
        self.assertEqual(self.run_task(), 'disabled')
        self.fetch.assert_not_called()
        self.publish.assert_not_called()

    def test_uses_existing_checksum_receiver(self):
        self.snapshot(240)
        self.fetch.side_effect = lambda output: output.write_bytes(b'feed')
        digest = hashlib.sha256(b'feed').hexdigest()
        self.publish.return_value = {'published': True, 'sha256': digest}
        self.assertEqual(self.run_task(), 'published')
        cmd, stream, root, enabled = self.publish.call_args.args
        self.assertEqual(cmd, 'news publish sina ' + digest)
        self.assertEqual(stream.read(), b'feed')
        self.assertEqual((root, enabled), (self.root, self.enabled))

    def test_normal_relay_wins_while_collecting(self):
        def arrive(output):
            output.write_bytes(b'feed')
            self.snapshot(1)
        self.fetch.side_effect = arrive
        self.assertEqual(self.run_task(), 'primary-restored')
        self.publish.assert_not_called()

    def test_collection_error_preserves_last_good_snapshot(self):
        self.snapshot(5000)
        old = self.file.read_bytes()
        self.fetch.side_effect = TimeoutError()
        with self.assertRaises(TimeoutError):
            self.run_task()
        self.assertEqual(self.file.read_bytes(), old)
        self.publish.assert_not_called()

    def test_invalid_receipt_is_not_success(self):
        self.fetch.side_effect = lambda output: output.write_bytes(b'feed')
        self.publish.return_value = {'published': True, 'sha256': 'mismatch'}
        with self.assertRaises(ValueError):
            self.run_task()

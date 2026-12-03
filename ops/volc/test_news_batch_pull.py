import datetime as dt
import hashlib
import io
import json
import sqlite3
import unittest
import urllib.error
import zipfile
from unittest.mock import patch

import news_batch_pull as pull


class NewsBatchPullTests(unittest.TestCase):
    def test_provenance_excludes_forks_validation_pull_requests_and_other_workflows(self):
        run = dict(path=pull.WORKFLOW, head_branch='master', event='schedule',
                   head_repository={'full_name': pull.REPO}, repository={'full_name': pull.REPO})
        self.assertTrue(pull.trusted(run))
        for change in ({'event': 'pull_request'}, {'head_branch': 'feature'},
                       {'path': '.github/workflows/other.yml'},
                       {'head_repository': {'full_name': 'other/stock'}}):
            self.assertFalse(pull.trusted(dict(run, **change)))

    def test_corrupt_archive_and_unexpected_files_are_rejected(self):
        for name, valid_hash in [('sina.json', False), ('../sina.json', True)]:
            archive = io.BytesIO()
            with zipfile.ZipFile(archive, 'w') as out:
                out.writestr(name, '{}')
            raw = archive.getvalue()
            digest = hashlib.sha256(raw if valid_hash else b'bad').hexdigest()
            redirect = urllib.error.HTTPError('https://api.github.com', 302, 'redirect',
                                              {'Location': 'https://storage.invalid/file'}, None)
            with patch.object(pull, 'api', side_effect=redirect), patch.object(
                    pull.urllib.request, 'urlopen', return_value=io.BytesIO(raw)):
                with self.assertRaises(ValueError):
                    pull.download(100, 'sha256:' + digest, 'sina')

    def test_commit_without_local_ack_retries_and_other_source_continues(self):
        db = sqlite3.connect(':memory:')
        db.execute('CREATE TABLE batches(id,run,kind,created,digest,raw,status)')
        now = dt.datetime.now(dt.timezone.utc).isoformat()
        for i, kind in enumerate(['sina', 'bloomberg', 'sina'], 1):
            db.execute('INSERT INTO batches VALUES(?,1,?,?,?,NULL,?)',
                       (i, kind, now, 'digest', 'pending'))
        committed = set()
        def apply(row, raw, shadow):
            if not committed:
                committed.add(row[0])
                raise OSError('simulated crash after database commit')
            committed.add(row[0])
        with patch.object(pull, 'metadata', return_value={}), patch.object(pull, 'trusted', return_value=True), \
                patch.object(pull, 'download', return_value=b'{}') as download, patch.object(pull, 'apply', side_effect=apply):
            with self.assertRaises(RuntimeError):
                pull.process(db, True)
            self.assertEqual([r[0] for r in db.execute("SELECT id FROM batches WHERE status='done'")], [2])
            pull.process(db, True)
            self.assertEqual(committed, {1, 2, 3})
            self.assertEqual(download.call_count, 3)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM batches WHERE status='done'").fetchone()[0], 3)

if __name__ == '__main__':
    unittest.main()

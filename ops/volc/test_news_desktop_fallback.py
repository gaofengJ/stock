import json
from unittest import TestCase
from unittest.mock import patch, Mock
import news_desktop_fallback as job


class DesktopTests(TestCase):
    def test_allow_only_local_user_proxy_and_respect_explicit_settings(self):
        with patch.object(job.sys, 'platform', 'win32'), patch.dict(job.os.environ, {'NO_PROXY': 'localhost'}, clear=True), \
                patch.object(job.urllib.request, 'getproxies_registry', create=True) as registry:
            registry.return_value = {'https': 'http://external.invalid:88'}
            job.use_system_proxy()
            self.assertNotIn('HTTPS_PROXY', job.os.environ)
            registry.return_value = {'https': 'http://127.0.0.1:1234'}
            job.use_system_proxy()
            self.assertEqual(job.os.environ['HTTPS_PROXY'], 'http://127.0.0.1:1234')
            job.os.environ['HTTPS_PROXY'] = 'http://localhost:4321'
            job.use_system_proxy()
            self.assertEqual(job.os.environ['HTTPS_PROXY'], 'http://localhost:4321')

    def test_fresh_or_unreadable_source_does_not_fetch(self):
        with patch.object(job, 'server', return_value={'sina': 'fresh'}), patch.object(job, 'deliver') as deliver:
            result = job.run({}, {'sina': {'lastCount': 12}})
            self.assertEqual(result['sina'], {'state': 'fresh', 'lastCount': 12})
            self.assertEqual(result['bloomberg']['state'], 'status-unavailable')
            deliver.assert_not_called()

    def test_unavailable_host_never_causes_a_blind_write(self):
        with patch.object(job, 'server', side_effect=TimeoutError()), patch.object(job, 'deliver') as deliver:
            result = job.run({}, {})
            self.assertTrue(all(result[k]['state'] == 'status-unavailable' for k in job.SOURCES))
            deliver.assert_not_called()

    def test_one_failure_does_not_block_the_other_source(self):
        with patch.object(job, 'server', return_value=dict.fromkeys(job.SOURCES, 'due')), \
                patch.object(job, 'deliver', side_effect=[ValueError('private'), {'state': 'published'}]):
            result = job.run(dict.fromkeys(job.SOURCES), {})
            self.assertEqual(result['bloomberg']['state'], 'failed')
            self.assertNotIn('private', json.dumps(result))
            self.assertEqual(result['sina']['state'], 'published')

    def test_publish_checks_receipt_or_accepts_primary_recovery(self):
        collector = Mock()
        collector.collect.side_effect = lambda path: path.write_bytes(b'{}')
        collector.validate_feed.return_value = {'items': [1], 'generated_at': 'time'}
        with patch.object(job, 'server', return_value={'state': 'primary-restored'}):
            self.assertEqual(job.deliver('sina', collector)['state'], 'primary-restored')
        with patch.object(job, 'server', return_value={'source': 'sina', 'published': True, 'sha256': 'wrong'}):
            with self.assertRaises(ValueError):
                job.deliver('sina', collector)

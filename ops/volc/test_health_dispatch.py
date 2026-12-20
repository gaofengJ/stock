import contextlib
import datetime as dt
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import health_dispatch as h


class HealthDispatchTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'state.json'
        self.now = 1800000000
        self.runs = []
        self.posts = []
        self.error = None

    def run_record(self, age=0, status='completed', conclusion='success', event='schedule'):
        return dict(id=123, head_branch='master', status=status, conclusion=conclusion, event=event,
                    created_at=dt.datetime.fromtimestamp(self.now-age, dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'))

    def api(self, suffix, token, payload=None):
        if payload is not None:
            # Intent must already be durable before POST.
            self.assertEqual(json.loads(self.path.read_text())['pendingAt'], self.now)
            self.posts.append(payload)
            if self.error:
                raise self.error
            return {}
        if not suffix:
            return {'state': 'active'}
        return {'workflow_runs': self.runs}

    def check(self):
        with contextlib.redirect_stdout(io.StringIO()):
            return h.check('fixture', self.path, self.now, self.api)

    def test_stale_check_dispatches_then_waits_without_duplicate(self):
        self.runs = [self.run_record(age=1800)]
        self.assertEqual(self.check()['outcome'], 'dispatched')
        self.assertEqual(self.check()['outcome'], 'awaiting_dispatch_confirmation')
        self.assertEqual(self.posts, [{'ref': 'master'}])
        self.runs.insert(0, self.run_record(event='workflow_dispatch'))
        self.assertEqual(self.check()['outcome'], 'skipped_recent_run')
        self.assertNotIn('pendingAt', json.loads(self.path.read_text()))

    def test_recent_failure_is_reported_without_retry_storm(self):
        self.runs = [self.run_record(age=100, conclusion='failure')]
        result = self.check()
        self.assertEqual(result['outcome'], 'skipped_recent_run')
        self.assertEqual(result['latestConclusion'], 'failure')
        self.assertFalse(self.posts)

    def test_active_and_stuck_active_never_dispatch(self):
        for age, outcome in [(10, 'skipped_active_run'), (3600, 'blocked_stale_active')]:
            self.runs = [self.run_record(age=age, status='queued')]
            self.assertEqual(self.check()['outcome'], outcome)
        self.assertFalse(self.posts)

    def test_ambiguous_post_survives_network_error_and_backoff(self):
        self.error = h.ApiError(uncertain=True)
        with self.assertRaises(h.ApiError):
            self.check()
        self.assertEqual(self.check()['outcome'], 'backoff')
        self.now += 301
        def broken(*args, **kwargs):
            raise h.ApiError(503)
        with contextlib.redirect_stdout(io.StringIO()), self.assertRaises(h.ApiError):
            h.check('fixture', self.path, self.now, broken)
        self.assertIn('pendingAt', json.loads(self.path.read_text()))
        self.assertEqual(len(self.posts), 1)

    def test_uncertain_post_can_retry_only_after_confirmation_window(self):
        self.error = h.ApiError(uncertain=True)
        with self.assertRaises(h.ApiError):
            self.check()
        self.now += 1201
        self.error = None
        self.assertEqual(self.check()['outcome'], 'dispatched')
        self.assertEqual(len(self.posts), 2)

    def test_definitive_auth_failure_has_backoff(self):
        self.error = h.ApiError(403)
        with self.assertRaises(h.ApiError):
            self.check()
        self.assertNotIn('pendingAt', json.loads(self.path.read_text()))
        self.assertEqual(self.check()['outcome'], 'backoff')

    def test_repeated_post_failure_keeps_exponential_backoff(self):
        self.error = h.ApiError(403)
        with self.assertRaises(h.ApiError): self.check()
        self.now += 301
        with self.assertRaises(h.ApiError): self.check()
        state = json.loads(self.path.read_text())
        self.assertEqual(state['failures'], 2)
        self.assertEqual(state['retryAfter'], self.now + 600)

    def test_recovery_clears_error_and_inactive_run_but_preserves_pending(self):
        self.path.write_text(json.dumps({'lastError': 'old', 'activeRunId': 999,
                                        'failures': 2, 'retryAfter': 0, 'pendingAt': self.now - 30}))
        self.runs = [self.run_record(age=100)]
        result = self.check()
        self.assertEqual(result['outcome'], 'awaiting_dispatch_confirmation')
        self.assertNotIn('lastError', result)
        self.assertNotIn('activeRunId', result)
        self.assertIn('pendingAt', result)
        self.assertEqual(result['failures'], 0)

    def test_transport_recovery_diagnostics_and_post_uncertainty(self):
        class Response(io.BytesIO):
            status = 200
            headers = {'Content-Length': '2', 'X-GitHub-Request-Id': 'SAFE:123'}
        for bad in [b'{', b'xx']:
            opener = type('Opener', (), {})()
            from unittest.mock import Mock
            opener.open = Mock(side_effect=[Response(bad), Response(b'{}')])
            log = io.StringIO()
            with patch.object(h.urllib.request, 'build_opener', return_value=opener), patch.object(h.time, 'sleep'), contextlib.redirect_stdout(log):
                self.assertEqual(h.request('/runs', 'SECRET'), {})
            self.assertEqual(opener.open.call_count, 2)
            self.assertNotIn('SECRET', log.getvalue())
            self.assertIn('SAFE:123', log.getvalue())
        opener.open = Mock(return_value=Response(b'{'))
        with patch.object(h.urllib.request, 'build_opener', return_value=opener), contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(h.ApiError) as error:
                h.request('/dispatches', 'SECRET', {'ref': 'master'})
        self.assertTrue(error.exception.uncertain)
        self.assertEqual(error.exception.category, 'incomplete_response')
        self.assertEqual(opener.open.call_count, 1)

    def test_corrupt_state_does_not_dispatch(self):
        self.path.write_text('{')
        with self.assertRaises(ValueError):
            self.check()
        self.assertFalse(self.posts)

    def test_old_active_run_outside_recent_page_prevents_duplicate_dispatch(self):
        calls = []
        def api(suffix, token, payload=None):
            calls.append(suffix)
            if not suffix: return {'state': 'active'}
            if 'status=queued' in suffix:
                return {'workflow_runs': [self.run_record(age=86400, status='queued')]}
            if 'status=' in suffix: return {'workflow_runs': []}
            self.assertIsNone(payload)
            return {'workflow_runs': [self.run_record(age=3600)]}
        with contextlib.redirect_stdout(io.StringIO()):
            state = h.check('fixture', self.path, self.now, api)
        self.assertEqual(state['outcome'], 'blocked_stale_active')
        self.assertIn('/runs?branch=master&per_page=10', calls)
        self.assertNotIn('/dispatches', calls)

    @patch.dict(h.os.environ, {'HEALTH_RETIRED_QUEUE_ID': '123'})
    def test_only_named_abandoned_first_attempt_can_be_retired(self):
        old = self.run_record(age=90000, status='queued', event='workflow_dispatch')
        old.update(run_attempt=1, updated_at=old['created_at'])
        for change in [dict(id=456), dict(run_attempt=2), dict(status='in_progress'),
                       dict(updated_at=self.run_record()['created_at']), dict(event='schedule')]:
            self.runs = [dict(old, **change)]
            self.assertEqual(self.check()['outcome'], 'blocked_stale_active')
        self.assertFalse(self.posts)
        self.runs = [old]
        result = self.check()
        self.assertEqual(result['outcome'], 'dispatched')
        self.assertEqual(result['retiredQueueId'], 123)

    @patch.dict(h.os.environ, {'HEALTH_RETIRED_QUEUE_ID': '123'})
    def test_retired_queue_record_does_not_hide_a_second_active_run(self):
        old = self.run_record(age=90000, status='queued', event='workflow_dispatch')
        old.update(run_attempt=1, updated_at=old['created_at'])
        def api(suffix, token, payload=None):
            if 'status=queued' in suffix:
                self.assertIn('per_page=2', suffix)
                return {'workflow_runs': [old, dict(old, id=456)]}
            return self.api(suffix, token, payload)
        with contextlib.redirect_stdout(io.StringIO()):
            result = h.check('fixture', self.path, self.now, api)
        self.assertEqual(result['activeRunId'], 456)
        self.assertEqual(result['outcome'], 'blocked_stale_active')
        self.assertFalse(self.posts)

    def test_failed_active_query_does_not_refresh_last_success(self):
        prior = self.now - 3600
        self.path.write_text(json.dumps({'successfulCheckAt': prior}))
        def api(suffix, token, payload=None):
            if not suffix: return {'state': 'active'}
            if 'status=' in suffix: raise h.ApiError(503)
            return {'workflow_runs': [self.run_record(age=3600)]}
        with contextlib.redirect_stdout(io.StringIO()), self.assertRaises(h.ApiError):
            h.check('fixture', self.path, self.now, api)
        state = json.loads(self.path.read_text())
        self.assertEqual(state['successfulCheckAt'], prior)
        self.assertEqual(state['outcome'], 'api_failed')
        self.assertEqual(self.check()['successfulCheckAt'], prior)


if __name__ == '__main__':
    unittest.main()

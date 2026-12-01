"""Real socket integration; run in a normal macOS terminal, not a socket-denied sandbox."""
import json
import queue
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from xml.sax.saxutils import escape

HELPER = sys.argv.pop(1)


class ServiceIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.events = queue.Queue()
        cls.process = subprocess.Popen([HELPER, 'serve', json.dumps({'server': True, 'renderer': True, 'name': 'IINA DLNA Test'})], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        cls.addClassCleanup(cls.cleanup)

        def consume():
            for line in cls.process.stdout:
                cls.events.put(json.loads(line))
        threading.Thread(target=consume, daemon=True).start()
        event = cls.events.get(timeout=15)
        if event.get('event') != 'ready':
            raise RuntimeError('Service could not start: ' + str(event.get('error', 'invalid ready event')))
        cls.endpoint, cls.token = event['endpoint'], event['token']

    @classmethod
    def cleanup(cls):
        if cls.process.poll() is None:
            cls.process.terminate()
            try:
                cls.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.process.kill()
                cls.process.wait()
        cls.process.stdout.close()
        cls.process.stderr.close()

    def request(self, path, data=None, headers=None, method=None):
        request = urllib.request.Request(self.endpoint + path, data=data, headers=headers or {}, method=method)
        return urllib.request.urlopen(request, timeout=12)

    def admin(self, action, **payload):
        with self.request('/session', json.dumps(dict(action=action, **payload)).encode(), {'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json'}) as response:
            return json.load(response)

    def soap(self, service, action, values):
        urn = 'urn:schemas-upnp-org:service:' + service + ':1'
        content = ''.join('<' + key + '>' + escape(str(value)) + '</' + key + '>' for key, value in values.items())
        body = ('<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:' + action + ' xmlns:u="' + urn + '">' + content + '</u:' + action + '></s:Body></s:Envelope>').encode()
        role = 'server' if service == 'ContentDirectory' else 'renderer'
        with self.request('/upnp/' + role + '/' + service + '/control', body, {'SOAPACTION': '"' + urn + '#' + action + '"', 'Content-Type': 'text/xml'}) as response:
            return response.read()

    def test_selected_media_range_and_revocation(self):
        content = b'synthetic-media-fixture' * 100
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'selected.mp4'
            path.write_bytes(content)
            shared = self.admin('share', path=str(path))
            self.assertNotIn(directory, json.dumps(shared))
            media_path = urllib.parse.urlsplit(shared['url']).path
            with self.request(media_path, headers={'Range': 'bytes=3-12'}) as response:
                self.assertEqual(response.status, 206)
                self.assertEqual(response.read(), content[3:13])
            browse = self.soap('ContentDirectory', 'Browse', {'ObjectID': '0', 'BrowseFlag': 'BrowseDirectChildren', 'Filter': '*', 'StartingIndex': 0, 'RequestedCount': 0, 'SortCriteria': ''})
            self.assertIn(b'selected.mp4', browse)
            self.assertNotIn(directory.encode(), browse)
            self.admin('unshare', id=shared['id'])
            with self.assertRaises(urllib.error.HTTPError) as context:
                self.request(media_path)
            self.assertEqual(context.exception.code, 404)

    def test_renderer_waits_for_ack_and_reports_state(self):
        outcome = queue.Queue()
        def remote():
            try:
                outcome.put(self.soap('AVTransport', 'SetAVTransportURI', {'InstanceID': 0, 'CurrentURI': 'http://nas/movie.mp4', 'CurrentURIMetaData': ''}))
            except Exception as error:
                outcome.put(error)
        worker = threading.Thread(target=remote)
        worker.start()
        event = self.events.get(timeout=5)
        self.assertEqual(event['event'], 'rendererCommand')
        self.assertEqual(event['command'], 'setURI')
        self.assertTrue(outcome.empty())
        self.admin('command-result', id=event['id'], ok=True, state={'url': 'http://nas/movie.mp4', 'transportState': 'STOPPED'})
        worker.join(timeout=12)
        result = outcome.get(timeout=1)
        if isinstance(result, Exception):
            raise result
        self.assertIn(b'SetAVTransportURIResponse', result)
        status = self.soap('AVTransport', 'GetMediaInfo', {'InstanceID': 0})
        self.assertIn(b'http://nas/movie.mp4', status)

    def test_session_requires_private_authorization(self):
        with self.assertRaises(urllib.error.HTTPError) as context:
            self.request('/session', b'{"action":"status"}')
        self.assertEqual(context.exception.code, 401)
        self.assertNotIn('token', self.admin('status'))


if __name__ == '__main__':
    unittest.main()

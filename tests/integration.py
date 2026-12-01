#!/usr/bin/env python3
"""Exercise the real helper against a local UPnP HTTP server (standard library only)."""
import html
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from xml.etree import ElementTree as ET

HELPER = str(Path(sys.argv.pop(1)).resolve()) if len(sys.argv) > 1 else ''
SOAP = 'http://schemas.xmlsoap.org/soap/envelope/'
SERVICE = 'urn:schemas-upnp-org:service:ContentDirectory:1'


class MiniDLNAFixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, text):
        body = text.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'text/xml; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == '/missing.xml':
            return self.reply(404, 'Not found')
        if self.path == '/invalid.xml':
            return self.reply(200, '<root>')
        self.reply(200, f'''<root xmlns="urn:schemas-upnp-org:device-1-0">
        <device><friendlyName>测试影院 &amp; NAS</friendlyName><UDN>uuid:fixture</UDN><serviceList><service>
        <serviceType>{SERVICE}</serviceType><controlURL>/ctl/ContentDir</controlURL>
        </service></serviceList></device></root>''')

    def do_POST(self):
        if self.path != '/ctl/ContentDir' or self.headers.get('SOAPAction') != f'"{SERVICE}#Browse"':
            return self.reply(400, 'Incorrect SOAP endpoint or action')
        tree = ET.fromstring(self.rfile.read(int(self.headers['Content-Length'])))
        browse = tree.find(f'{{{SOAP}}}Body/{{{SERVICE}}}Browse')
        if browse is None or browse.findtext('BrowseFlag') != 'BrowseDirectChildren':
            return self.reply(400, 'Incorrect BrowseFlag')
        object_id = browse.findtext('ObjectID')
        start = int(browse.findtext('StartingIndex'))
        count = int(browse.findtext('RequestedCount'))
        if count != 100:
            return self.reply(400, 'Incorrect page size')
        if object_id == 'bad':
            return self.reply(500, f'<s:Envelope xmlns:s="{SOAP}"><s:Body><s:Fault><detail><UPnPError><errorCode>701</errorCode><errorDescription>No Such Object</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>')
        if object_id == 'empty':
            didl, returned, total = '<DIDL-Lite/>', 0, 0
        elif object_id == '0' and start == 0:
            didl, returned, total = '<DIDL-Lite><container id="movies" parentID="0" childCount="101"><title>电影</title></container></DIDL-Lite>', 1, 1
        else:
            # Use an ID with XML metacharacters to check request escaping end to end.
            if object_id not in ['movies', '电影<&']:
                return self.reply(400, 'ObjectID was not preserved')
            returned, total = (100, 101) if start == 0 else (1, 101)
            items = []
            for index in range(start, start + returned):
                items.append(f'<item id="{index}" parentID="movies"><title>电影 {index} &amp; 海</title><res protocolInfo="http-get:*:image/jpeg:*">/thumb.jpg</res><res protocolInfo="http-get:*:video/mp4:*" size="1024" duration="00:02:00.000">/media/{index}.mp4?a=1&amp;b=2</res></item>')
            didl = '<DIDL-Lite>' + ''.join(items) + '</DIDL-Lite>'
        self.reply(200, f'<s:Envelope xmlns:s="{SOAP}"><s:Body><u:BrowseResponse xmlns:u="{SERVICE}"><Result>{html.escape(didl)}</Result><NumberReturned>{returned}</NumberReturned><TotalMatches>{total}</TotalMatches></u:BrowseResponse></s:Body></s:Envelope>')


class IntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), MiniDLNAFixture)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f'http://127.0.0.1:{cls.server.server_port}'
        cls.location = cls.base + '/rootDesc.xml'

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)

    def run_helper(self, *args, success=True):
        result = subprocess.run([HELPER, *args], capture_output=True, text=True, timeout=25)
        data = json.loads(result.stdout)
        self.assertEqual(result.returncode, 0 if success else 1, result.stderr + result.stdout)
        return data

    def test_description_and_relative_service_url(self):
        result = self.run_helper('describe', self.location)
        self.assertEqual(result['name'], '测试影院 & NAS')
        self.assertEqual(result['controlURL'], self.base + '/ctl/ContentDir')

    def test_real_soap_browse_and_second_page(self):
        root = self.run_helper('browse', self.location, '0', '0', '100')
        self.assertEqual(root['entries'][0]['id'], 'movies')
        first = self.run_helper('browse', self.location, 'movies', '0', '100')
        self.assertEqual(len(first['entries']), 100)
        self.assertEqual(first['entries'][0]['url'], self.base + '/media/0.mp4?a=1&b=2')
        self.assertEqual(first['entries'][0]['title'], '电影 0 & 海')
        second = self.run_helper('browse', self.location, 'movies', '100', '100')
        self.assertEqual(second['entries'][0]['id'], '100')
        self.assertEqual(second['totalMatches'], 101)

    def test_escaped_object_id_and_empty_directory(self):
        page = self.run_helper('browse', self.location, '电影<&', '100', '100')
        self.assertEqual(page['numberReturned'], 1)
        self.assertEqual(self.run_helper('browse', self.location, 'empty', '0', '100')['entries'], [])

    def test_network_faults_and_invalid_inputs_are_json_errors(self):
        self.assertIn('No Such Object', self.run_helper('browse', self.location, 'bad', '0', '100', success=False)['error'])
        self.assertIn('404', self.run_helper('describe', self.base + '/missing.xml', success=False)['error'])
        self.assertIn('XML', self.run_helper('describe', self.base + '/invalid.xml', success=False)['error'])
        self.assertIn('HTTP', self.run_helper('describe', 'file:///etc/passwd', success=False)['error'])
        self.assertIn('parameters', self.run_helper('browse', self.location, '0', '-1', '100', success=False)['error'])


if __name__ == '__main__':
    if not HELPER or not Path(HELPER).is_file():
        sys.exit('Usage: python3 tests/integration.py /path/to/dlna-helper')
    unittest.main(verbosity=2)

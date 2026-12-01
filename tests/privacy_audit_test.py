import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('audit', Path(__file__).resolve().parents[1] / 'scripts/privacy-audit.py')
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class PrivacyAuditTests(unittest.TestCase):
    def test_detects_credentials_and_personal_paths(self):
        samples = [b'gh' + b'p_' + b'X' * 36, b'AK' + b'IA' + b'Z' * 16,
                   b'/Us' + b'ers/private-person/project', b'https://name:' + b'password@' + b'example.invalid',
                   b'-----BEGIN ' + b'PRIVATE KEY-----']
        for value in samples:
            with self.subTest(value=value[:4]):
                self.assertTrue(audit.findings(value))

    def test_fixture_is_explicit_and_findings_do_not_return_values(self):
        self.assertEqual(audit.findings(b'/Users/test/plugin'), [])
        self.assertEqual(audit.findings(b'line one\n' + b'/ho' + b'me/person/project'), [('personal-path', 2)])


if __name__ == '__main__':
    unittest.main()

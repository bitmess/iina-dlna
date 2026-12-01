#!/usr/bin/env python3
"""Offline release scan. Findings contain locations and categories, never matched secrets."""
import argparse
import re
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]
EXCLUDED = {'.git', '.build', '.swiftpm', 'node_modules', '__pycache__', 'dist'}
RULES = {
    'private-key': rb'-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----',
    'github-token': rb'(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})',
    'openai-token': rb'sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}',
    'aws-access-key': rb'(?:AKIA|ASIA)[A-Z0-9]{16}',
    'personal-path': rb'/(?:Users|home)/[^/\s\x00"\'<>]+',
    'credential-url': rb'https?://[^/\s:@]+:[^/\s@]+@',
    'email-address': rb'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}',
}
PATTERNS = {name: re.compile(pattern) for name, pattern in RULES.items()}


def findings(data):
    result = []
    for category, pattern in PATTERNS.items():
        for match in pattern.finditer(data):
            # Explicitly synthetic filesystem fixture; no general tests exemption.
            if category == 'personal-path' and match.group() == b'/Users/test':
                continue
            result.append((category, data.count(b'\n', 0, match.start()) + 1))
    return result


def source_files(root):
    for path in sorted(root.rglob('*')):
        relative = path.relative_to(root)
        if any(part in EXCLUDED for part in relative.parts):
            continue
        if path.is_file() or path.is_symlink():
            yield path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--artifacts', action='store_true', help='also scan the packaged plugin and ZIP contents')
    args = parser.parse_args()
    issues = []
    count = 0

    def scan(path, label):
        nonlocal count
        if path.is_symlink():
            issues.append((label, 0, 'symlink-review-required'))
            return
        count += 1
        data = path.read_bytes()
        issues.extend((label, line, category) for category, line in findings(data))
        name = path.name.lower()
        if (name == '.env' or name.startswith('.env.') and not name.endswith(('.example', '.sample'))) or path.suffix.lower() in {'.p12', '.pfx', '.key', '.pem', '.mobileprovision'}:
            issues.append((label, 0, 'sensitive-file'))

    for path in source_files(ROOT):
        scan(path, str(path.relative_to(ROOT)))
    if args.artifacts:
        package = ROOT / 'dist/DLNA.iinaplugin'
        archive = ROOT / 'dist/DLNA.iinaplgz'
        if not package.is_dir() or not archive.is_file():
            issues.append(('dist', 0, 'missing-artifacts'))
        else:
            for path in sorted(package.rglob('*')):
                if path.is_file() or path.is_symlink():
                    scan(path, str(path.relative_to(ROOT)))
            with zipfile.ZipFile(archive) as bundle:
                for entry in bundle.infolist():
                    if entry.is_dir():
                        continue
                    count += 1
                    data = bundle.read(entry)
                    issues.extend(('archive:' + entry.filename, line, category) for category, line in findings(data))
                    if '__MACOSX' in entry.filename or '.DS_Store' in entry.filename:
                        issues.append(('archive:' + entry.filename, 0, 'finder-metadata'))
    for label, line, category in issues:
        print(f'{label}:{line}: {category} (value redacted)')
    print(f'Scanned {count} files; {len(issues)} findings. Manual runtime/privacy review is also required.')
    return bool(issues)


if __name__ == '__main__':
    raise SystemExit(main())

#!/usr/bin/env python3
"""Generate identity-unicode-data.mjs from the pinned, hash-verified UCD 15.1 files.

Usage: python3 identity-generate-unicode.py /path/to/ucd /path/to/output.mjs
For official URLs, SHA-256 hashes, and Unicode license, see identity-design.md and
identity-UNICODE-LICENSE.txt. The output deliberately excludes Turkic mappings.
"""
import hashlib
import json
import pathlib
import sys

EXPECTED = {
    'UnicodeData.txt': '2fc713e6a31a87c4850a37fe2caffa4218180fadb5de86b43a143ddb4581fb86',
    'DerivedAge.txt': '04e16379344bdb9973cdb6f6bf0a5dd66f7cd41b014cd9f79d848768ae757256',
    'CaseFolding.txt': '4e55acfdc32825a22e87670e9056a3bf94ad7c5400065778e9e10f8314372bcf',
}
if len(sys.argv) != 3:
    raise SystemExit(__doc__)
source, output = map(pathlib.Path, sys.argv[1:])
for name, expected in EXPECTED.items():
    actual = hashlib.sha256((source / name).read_bytes()).hexdigest()
    if actual != expected:
        raise SystemExit(f'Hash mismatch for {name}: {actual}')


def merge(ranges):
    out = []
    for start, end in sorted(ranges):
        if out and start <= out[-1][1] + 1:
            out[-1][1] = max(out[-1][1], end)
        else:
            out.append([start, end])
    return [value for pair in out for value in pair]


assigned = []
for line in (source / 'DerivedAge.txt').read_text(encoding='utf8').splitlines():
    line = line.split('#')[0].strip()
    if not line:
        continue
    code, version = map(str.strip, line.split(';'))
    if tuple(map(int, version.split('.'))) > (15, 1):
        continue
    start, *end = code.split('..')
    assigned.append((int(start, 16), int(end[0], 16) if end else int(start, 16)))

letters = []
first = None
for line in (source / 'UnicodeData.txt').read_text(encoding='utf8').splitlines():
    row = line.split(';')
    cp, name, category = int(row[0], 16), row[1], row[2]
    if name.endswith(', First>'):
        first = (cp, category)
        continue
    if name.endswith(', Last>'):
        assert first and first[1] == category
        start, first = first[0], None
    else:
        start = cp
    if category[0] in 'LN':
        letters.append((start, cp))
assert first is None

fold = {}
for line in (source / 'CaseFolding.txt').read_text(encoding='utf8').splitlines():
    line = line.split('#')[0].strip()
    if not line:
        continue
    cp, status, mapping, *_ = map(str.strip, line.split(';'))
    if status in ('C', 'F'):
        fold[int(cp, 16)] = ''.join(chr(int(x, 16)) for x in mapping.split())

dump = lambda obj: json.dumps(obj, separators=(',', ':'), ensure_ascii=True)
content = ('// GENERATED, Unicode 15.1.0 UCD. See identity-design.md for sources, hashes,\n'
           '// license and regeneration provenance. C/F full case folding, not Turkic T.\n')
content += 'export const assignedRanges = ' + dump(merge(assigned)) + ';\n'
content += 'export const letterNumberRanges = ' + dump(merge(letters)) + ';\n'
content += 'export const fullFold = new Map(' + dump(sorted(fold.items())) + ');\n'
output.write_text(content, encoding='utf8')

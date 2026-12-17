#!/usr/bin/env bash
# Build locally from this working tree, not from the last commit.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 - <<'PY'
import json, os, re, tempfile, zipfile
from pathlib import Path
from html.parser import HTMLParser

manifest = json.loads(Path('manifest.json').read_text())
version = manifest['version']
if not re.fullmatch(r'[0-9]+(?:\.[0-9]+){0,3}', version):
    raise SystemExit('Invalid manifest version')
files = {'manifest.json', 'popup.html', 'popup.js', 'providers.js', 'storage.js',
         'quality.js', 'inline.js', 'editor.css', 'LICENSE', *manifest['icons'].values()}
class PopupScripts(HTMLParser):
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'script' and attrs.get('src') not in files:
            raise SystemExit('Popup script missing from packaging list: ' + str(attrs.get('src')))
        if tag == 'link' and attrs.get('rel') == 'stylesheet' and attrs.get('href') not in files:
            raise SystemExit('Stylesheet missing from packaging list: ' + str(attrs.get('href')))
PopupScripts().feed(Path('popup.html').read_text())
for name in sorted(files):
    p = Path(name)
    if p.resolve().parent not in (Path.cwd(), Path.cwd()/'icons') or not p.is_file():
        raise SystemExit(f'Missing or unexpected release file: {name}')
Path('dist').mkdir(exist_ok=True)
target = Path(f'dist/Promptly-{version}.zip')
with tempfile.TemporaryDirectory(dir='dist') as stage:
    tmp = Path(stage) / target.name
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name in sorted(files):
            archive.write(name, name)
    with zipfile.ZipFile(tmp) as archive:
        if archive.testzip() or set(archive.namelist()) != files:
            raise SystemExit('ZIP verification failed')
    os.replace(tmp, target)
print(target)
PY

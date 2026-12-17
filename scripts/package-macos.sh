#!/usr/bin/env bash
# Build the native app without launching it. Prior releases stay in dist/.
set -euo pipefail
cd "$(dirname "$0")/.."
fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 0 ]] || fail 'Usage: scripts/package-macos.sh'
[[ $(uname -s) == Darwin ]] || fail 'A macOS host with Swift and a macOS SDK is required.'
arch=$(uname -m)
# A translated shell on Apple Silicon still builds for the native hardware.
if [[ $(sysctl -in hw.optional.arm64) == 1 ]]; then arch=arm64; fi
case "$arch" in arm64|x86_64) ;; *) fail "Unsupported host architecture: $arch" ;; esac

app=Promptly.app
zip="Promptly-macOS-$arch.zip"
[[ ! -L dist ]] || fail 'Refusing to write through a symlinked dist directory.'
mkdir -p dist
lock=dist/.package-macos.lock
mkdir "$lock" || fail "Another build may be active: $lock"
trap 'rmdir "$lock"' EXIT
stage=$(mktemp -d dist/.package-macos.XXXXXX)
trap 'rm -R -- "$stage"; rmdir "$lock"' EXIT
contents="$stage/$app/Contents"
editor="$contents/Resources/editor"
mkdir -p "$contents/MacOS" "$editor"
cp LICENSE "$contents/Resources/LICENSE"
cp macos/Info.plist "$contents/Info.plist"
plutil -lint "$contents/Info.plist"
cp quality.js providers.js storage.js popup.js editor.css macos/desktop.js macos/review.js macos/review-ui.js macos/index.html "$editor/"
# No Chrome manifest, content script, or extension-only popup HTML in the app.
MACOSX_DEPLOYMENT_TARGET=14.0 xcrun --sdk macosx swiftc -O -target "$arch-apple-macosx14.0" \
  macos/main.swift -o "$contents/MacOS/Promptly"
[[ -x "$contents/MacOS/Promptly" ]] || fail 'Missing app executable.'
[[ $(xcrun lipo -archs "$contents/MacOS/Promptly") == "$arch" ]] || fail 'Unexpected executable architecture.'
codesign --force --sign - "$stage/$app"
codesign --verify --strict "$stage/$app"

ditto -c -k --norsrc --noextattr --noqtn --keepParent "$stage/$app" "$stage/$zip"
unzip -tq "$stage/$zip"
# Check the archive against the intended bundle, not just against the staging tree.
{
  printf '%s\n' "$app/Contents/Info.plist" "$app/Contents/Resources/LICENSE" "$app/Contents/MacOS/Promptly" "$app/Contents/_CodeSignature/CodeResources"
  for asset in quality.js providers.js storage.js popup.js editor.css desktop.js review.js review-ui.js index.html; do
    printf '%s/Contents/Resources/editor/%s\n' "$app" "$asset"
  done
} | LC_ALL=C sort > "$stage/expected"
unzip -Z1 "$stage/$zip" | grep -v '/$' | LC_ALL=C sort > "$stage/actual"
diff -u "$stage/expected" "$stage/actual"

# Rotate only the two named outputs. Never delete or merge a previous bundle.
for target in "dist/$app" "dist/$zip"; do
  [[ ! -L "$target" ]] || fail "Refusing symlink: $target"
done
[[ ! -e "dist/$app" || -d "dist/$app" ]] || fail "Unexpected existing dist/$app"
[[ ! -e "dist/$zip" || -f "dist/$zip" ]] || fail "Unexpected existing dist/$zip"
if [[ -e "dist/$app" || -e "dist/$zip" ]]; then
  previous=$(mktemp -d dist/Promptly-previous.XXXXXX)
  printf 'Preserving prior outputs in %s\n' "$previous"
  for name in "$app" "$zip"; do
    if [[ -e "dist/$name" ]]; then mv "dist/$name" "$previous/"; fi
  done
fi
mv "$stage/$app" "dist/$app"
mv "$stage/$zip" "dist/$zip"
printf '%s\n' "dist/$app" "dist/$zip"

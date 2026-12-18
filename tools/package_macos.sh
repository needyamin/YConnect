#!/usr/bin/env bash
# YConnect macOS packaging (run on a macOS host with spid3r on PATH).
#
# Produces, in dist/:
#   YConnect-<ver>-macos-<arch>.dmg   disk image containing YConnect.app + Applications link
#
# .dmg with an .app bundle is the recommended macOS format for YConnect: one
# download, drag to Applications, no installer scripts (a .pkg would only add
# a wizard for files that are just copied). The bundle is ad-hoc signed so it
# launches locally; for distribution without Gatekeeper warnings sign with a
# Developer ID and notarize (see the notes printed at the end).
#
# The app runs from source through Spid3r (see README "OS support"):
#   spid3r gui src/main.matrix --html ui/desktop/index.html
#
# Usage:  tools/package_macos.sh
# Written on Windows; not executed on a macOS host yet.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

VERSION="$(sed -n 's/^version[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' spider.toml | head -n1)"
[ -n "$VERSION" ] || VERSION="0.0.0"
ARCH="$(uname -m)"
[ "$ARCH" = "arm64" ] || ARCH="x86_64"

for t in sips iconutil codesign hdiutil plutil; do
  command -v "$t" >/dev/null 2>&1 || { echo "missing macOS tool: $t (run this on macOS)" >&2; exit 1; }
done
command -v spid3r >/dev/null 2>&1 || echo "note: spid3r is not on PATH here; the .app will look for it on the user's PATH at launch."

OUT="$ROOT/dist"
STAGE="$ROOT/build/macos"
APP="$STAGE/YConnect.app"
DMGROOT="$STAGE/dmg"
BUNDLE_ID="com.yconnect.YConnect"

rm -rf "$STAGE"
mkdir -p "$OUT" "$APP/Contents/MacOS" "$APP/Contents/Resources/app" "$DMGROOT"

# 1. Type-check, then copy the runtime files.
spid3r check src >/dev/null
cp spider.toml "$APP/Contents/Resources/app/"
cp -r src ui tools "$APP/Contents/Resources/app/"
for f in README.md SECURITY.md TROUBLESHOOTING.md CHANGELOG.md; do
  [ -f "$f" ] && cp "$f" "$APP/Contents/Resources/app/"
done

# 2. Launcher (Finder starts with a minimal PATH, so add the usual spid3r spots).
cat > "$APP/Contents/MacOS/YConnect" <<'LAUNCHER'
#!/bin/sh
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP="$DIR/Resources/app"
exec spid3r gui "$APP/src/main.matrix" --html "$APP/ui/desktop/index.html" "$@"
LAUNCHER
chmod +x "$APP/Contents/MacOS/YConnect"

# 3. Info.plist.
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>YConnect</string>
  <key>CFBundleDisplayName</key><string>YConnect</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleExecutable</key><string>YConnect</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.utilities</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>Copyright (c) 2026 ANSNEW TECH. MIT license</string>
</dict>
</plist>
PLIST
plutil -lint "$APP/Contents/Info.plist" >/dev/null

# 4. AppIcon.icns from ui/desktop/icon.png (512 px source; sips builds the sizes).
ICONSET="$STAGE/AppIcon.iconset"
mkdir -p "$ICONSET"
SRC_ICON="ui/desktop/icon.png"
mk() { sips -z "$1" "$1" "$SRC_ICON" --out "$ICONSET/$2" >/dev/null; }
mk 16   icon_16x16.png
mk 32   icon_16x16@2x.png
mk 32   icon_32x32.png
mk 64   icon_32x32@2x.png
mk 128  icon_128x128.png
mk 256  icon_128x128@2x.png
mk 256  icon_256x256.png
mk 512  icon_256x256@2x.png
mk 512  icon_512x512.png
mk 1024 icon_512x512@2x.png
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

# 5. Code signature: ad-hoc by default. Set CODESIGN_IDENTITY to a Developer ID
#    for a distributable build (then notarize; see notes below).
IDENTITY="${CODESIGN_IDENTITY:--}"
if [ "$IDENTITY" = "-" ]; then
  codesign --force --deep --sign - "$APP"
else
  codesign --force --deep --options runtime --timestamp --sign "$IDENTITY" "$APP"
fi
codesign --verify --deep --strict "$APP" && echo "codesign: ok ($IDENTITY)"

# 6. Disk image: YConnect.app + an Applications symlink for drag-to-install.
cp -R "$APP" "$DMGROOT/"
ln -s /Applications "$DMGROOT/Applications"
DMG="$OUT/YConnect-${VERSION}-macos-${ARCH}.dmg"
rm -f "$DMG"
hdiutil create -volname "YConnect ${VERSION}" -srcfolder "$DMGROOT" -ov -format UDZO -quiet "$DMG"
echo "dmg:    $DMG"
echo "  sha256: $(shasum -a 256 "$DMG" | cut -d' ' -f1)"

if [ "$IDENTITY" = "-" ]; then
  echo ""
  echo "This build is ad-hoc signed: it runs on the Mac that built it, but other Macs"
  echo "will show \"unidentified developer\" until it is signed and notarized:"
  echo "  export CODESIGN_IDENTITY=\"Developer ID Application: Your Name (TEAMID)\""
  echo "  tools/package_macos.sh"
  echo "  xcrun notarytool submit \"$DMG\" --keychain-profile yconnect --wait"
  echo "  xcrun stapler staple \"$DMG\""
fi
echo "Done."

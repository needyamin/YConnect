#!/usr/bin/env bash
# YConnect Linux packaging (run on a Linux host with spid3r on PATH).
#
# Produces, in dist/:
#   YConnect-<ver>-linux-<arch>.AppImage   single file, no root, no sandbox (needs appimagetool)
#   YConnect-<ver>-linux-<arch>.deb        Debian/Ubuntu package (needs dpkg-deb)
#
# AppImage is the recommended Linux format for YConnect: it is one executable
# file like the Windows portable exe, needs no repository or root, and - unlike
# Flatpak/Snap - it does not sandbox the network, which YConnect's LAN sockets
# (47800-47802, 47810, 47880) and discovery beacons rely on.
#
# The app itself is run from source (see README "OS support"): the launcher
# calls `spid3r gui src/main.matrix --html ui/desktop/index.html`.
#
# Usage:  tools/package_linux.sh [--appimage-only | --deb-only]
# Written on Windows; not executed on a Linux host yet.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

MODE="${1:-both}"
VERSION="$(sed -n 's/^version[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' spider.toml | head -n1)"
[ -n "$VERSION" ] || VERSION="0.0.0"

case "$(uname -m)" in
  x86_64|amd64) ARCH="x86_64"; DEBARCH="amd64" ;;
  aarch64|arm64) ARCH="aarch64"; DEBARCH="arm64" ;;
  *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

command -v spid3r >/dev/null 2>&1 || { echo "spid3r not found on PATH (needed to run YConnect)" >&2; exit 1; }

OUT="$ROOT/dist"
STAGE="$ROOT/build/linux"
APPDIR="$STAGE/YConnect-${VERSION}-linux-${ARCH}.AppDir"
APPNAME="yconnect"
LIBDIR="usr/lib/${APPNAME}"

rm -rf "$STAGE"
mkdir -p "$OUT" "$APPDIR/$LIBDIR" "$APPDIR/usr/bin" "$APPDIR/usr/share/applications" \
         "$APPDIR/usr/share/icons/hicolor/256x256/apps" "$APPDIR/usr/share/icons/hicolor/512x512/apps" \
         "$APPDIR/usr/share/doc/${APPNAME}"

# 1. Type-check, then copy the runtime files (same layout the Windows build ships).
spid3r check src >/dev/null
cp spider.toml "$APPDIR/$LIBDIR/"
cp -r src "$APPDIR/$LIBDIR/"
cp -r ui "$APPDIR/$LIBDIR/"
cp -r tools "$APPDIR/$LIBDIR/"
for f in README.md SECURITY.md TROUBLESHOOTING.md CHANGELOG.md; do
  [ -f "$f" ] && cp "$f" "$APPDIR/$LIBDIR/" && cp "$f" "$APPDIR/usr/share/doc/${APPNAME}/"
done

# 2. Launcher: AppDir is set by AppImage; an installed .deb sets it to /opt/yconnect.
cat > "$APPDIR/usr/bin/$APPNAME" <<'LAUNCHER'
#!/bin/sh
# YConnect launcher: runs the desktop GUI from the bundled source with Spid3r.
BASE="${APPDIR:-/opt/yconnect}"
APP="$BASE/usr/lib/yconnect"
exec spid3r gui "$APP/src/main.matrix" --html "$APP/ui/desktop/index.html" "$@"
LAUNCHER
chmod +x "$APPDIR/usr/bin/$APPNAME"
cp "$APPDIR/usr/bin/$APPNAME" "$APPDIR/AppRun"

# 3. Desktop entry + icons.
cat > "$APPDIR/usr/share/applications/$APPNAME.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=YConnect
Comment=Private LAN mesh for files, remote control, and power
Exec=$APPNAME
Icon=$APPNAME
Terminal=false
Categories=Network;Utility;FileTransfer;RemoteAccess;
StartupNotify=true
DESKTOP
cp "$APPDIR/usr/share/applications/$APPNAME.desktop" "$APPDIR/$APPNAME.desktop"
cp ui/desktop/icon.png "$APPDIR/$APPNAME.png"
cp ui/desktop/icon.png "$APPDIR/usr/share/icons/hicolor/256x256/apps/$APPNAME.png"
cp ui/desktop/icon.png "$APPDIR/usr/share/icons/hicolor/512x512/apps/$APPNAME.png"

# 4. AppImage (recommended).
if [ "$MODE" != "--deb-only" ]; then
  APPIMAGE="$OUT/YConnect-${VERSION}-linux-${ARCH}.AppImage"
  TOOL="${APPIMAGETOOL:-}"
  if [ -z "$TOOL" ]; then TOOL="$(command -v appimagetool || true)"; fi
  if [ -n "$TOOL" ]; then
    rm -f "$APPIMAGE"
    ARCH="$ARCH" "$TOOL" --no-appstream "$APPDIR" "$APPIMAGE"
    chmod +x "$APPIMAGE"
    echo "AppImage: $APPIMAGE"
    echo "  run:    chmod +x $APPIMAGE && ./$APPIMAGE"
    echo "  sha256: $(sha256sum "$APPIMAGE" | cut -d' ' -f1)"
  else
    echo "appimagetool not found - skipped AppImage."
    echo "  install it from https://github.com/AppImage/appimagetool/releases (or set APPIMAGETOOL=/path/to/appimagetool)"
    echo "  the prepared AppDir is at: $APPDIR"
  fi
fi

# 5. .deb (optional, for Debian/Ubuntu users who prefer apt/dpkg).
if [ "$MODE" != "--appimage-only" ]; then
  if command -v dpkg-deb >/dev/null 2>&1; then
    DEBROOT="$STAGE/deb"
    rm -rf "$DEBROOT"
    mkdir -p "$DEBROOT/DEBIAN" "$DEBROOT/opt/$APPNAME/usr" "$DEBROOT/usr/bin" \
             "$DEBROOT/usr/share/applications" \
             "$DEBROOT/usr/share/icons/hicolor/256x256/apps" \
             "$DEBROOT/usr/share/icons/hicolor/512x512/apps" \
             "$DEBROOT/usr/share/doc/$APPNAME"
    # Program lives in /opt/yconnect (the launcher's default BASE when APPDIR is unset).
    cp -r "$APPDIR/$LIBDIR" "$DEBROOT/opt/$APPNAME/usr/"
    cp -r "$APPDIR/usr/bin" "$DEBROOT/opt/$APPNAME/usr/"
    ln -sf "/opt/$APPNAME/usr/bin/$APPNAME" "$DEBROOT/usr/bin/$APPNAME"
    cp "$APPDIR/usr/share/applications/$APPNAME.desktop" "$DEBROOT/usr/share/applications/"
    cp ui/desktop/icon.png "$DEBROOT/usr/share/icons/hicolor/256x256/apps/$APPNAME.png"
    cp ui/desktop/icon.png "$DEBROOT/usr/share/icons/hicolor/512x512/apps/$APPNAME.png"
    cp -r "$APPDIR/usr/share/doc/$APPNAME/." "$DEBROOT/usr/share/doc/$APPNAME/"
    SIZE_KB="$(du -sk "$DEBROOT" | cut -f1)"
    cat > "$DEBROOT/DEBIAN/control" <<CONTROL
Package: $APPNAME
Version: $VERSION
Section: net
Priority: optional
Architecture: $DEBARCH
Installed-Size: $SIZE_KB
Maintainer: ANSNEW TECH. <noreply@users.noreply.github.com>
Homepage: https://github.com/needyamin/YConnect
Description: Private LAN mesh for files, remote control, and power
 YConnect links a Windows desktop and a phone directly on the local network:
 files with resume, remote trackpad/keyboard/clipboard, consent-gated screen
 view and a cancelable power countdown. No cloud, no account, no telemetry.
 .
 Requires the Spid3r runtime (spid3r) on PATH to run.
CONTROL
    DEB="$OUT/YConnect-${VERSION}-linux-${ARCH}.deb"
    rm -f "$DEB"
    dpkg-deb --build --root-owner-group "$DEBROOT" "$DEB" >/dev/null
    echo "deb:      $DEB"
    echo "  install: sudo dpkg -i $DEB   (or: sudo apt install ./$(basename "$DEB"))"
    echo "  sha256:  $(sha256sum "$DEB" | cut -d' ' -f1)"
  else
    echo "dpkg-deb not found - skipped .deb."
  fi
fi

echo "Done."

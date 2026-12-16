#!/bin/bash
set -euo pipefail
export COPYFILE_DISABLE=1

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
EXT_SRC="$ROOT_DIR/extension"
SCRIPTS_DIR="$ROOT_DIR/installer/scripts"
README_SRC="$ROOT_DIR/installer/Read Me.txt"
DIST_DIR="$ROOT_DIR/dist"

APP_VERSION="$(node -p "require('$ROOT_DIR/package.json').version")"
PKG_ID="com.dowstream.premiere.pkg"
PKG_NAME="Install SwiftEdit.pkg"
DMG_NAME="SwiftEdit-${APP_VERSION}-Mac-Installer.dmg"
WIN_ZIP_NAME="SwiftEdit-${APP_VERSION}-Win-Installer.zip"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/swiftedit-build.XXXXXX")"
PAYLOAD_DIR="$WORK_DIR/payload"
DMG_STAGE="$WORK_DIR/dmg-stage"
WIN_STAGE="$WORK_DIR/win-stage/SwiftEdit-Win-Installer"
DEST_EXT="$PAYLOAD_DIR/Library/Application Support/Adobe/CEP/extensions/com.dowstream.premiere"

cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

mkdir -p "$DEST_EXT" "$DMG_STAGE" "$DIST_DIR"

echo "==> Staging macOS CEP extension files (SwiftEdit v${APP_VERSION})..."
cp -R "$EXT_SRC/." "$DEST_EXT/"
rm -f "$DEST_EXT/binaries/.gitkeep"
find "$PAYLOAD_DIR" -name "._*" -delete 2>/dev/null || true

if [ -d "$DEST_EXT/binaries" ]; then
  chmod +x "$DEST_EXT/binaries/"* 2>/dev/null || true
fi
chmod +x "$SCRIPTS_DIR/postinstall"

echo "==> Building macOS package: $PKG_NAME (v${APP_VERSION})"
pkgbuild \
  --root "$PAYLOAD_DIR" \
  --scripts "$SCRIPTS_DIR" \
  --identifier "$PKG_ID" \
  --version "$APP_VERSION" \
  --install-location "/" \
  "$DIST_DIR/$PKG_NAME"

echo "==> Creating and verifying macOS DMG: $DMG_NAME"
cp "$DIST_DIR/$PKG_NAME" "$DMG_STAGE/$PKG_NAME"
cp "$README_SRC" "$DMG_STAGE/Read Me.txt"
rm -f "/tmp/$DMG_NAME" "$DIST_DIR/$DMG_NAME"
hdiutil create \
  -volname "SwiftEdit Installer" \
  -srcfolder "$DMG_STAGE" \
  -ov \
  -format UDZO \
  "/tmp/$DMG_NAME"
hdiutil verify "/tmp/$DMG_NAME"
mv -f "/tmp/$DMG_NAME" "$DIST_DIR/$DMG_NAME"

echo "==> Building Windows installer zip: $WIN_ZIP_NAME"
mkdir -p "$WIN_STAGE/extension" "$WIN_STAGE/hotkey-helper"
cp "$ROOT_DIR/installer/win/Install-SwiftEdit.bat" "$ROOT_DIR/installer/win/install-win.ps1" "$WIN_STAGE/"
cp "$ROOT_DIR/installer/hotkey-helper/SwiftEditHotkey.cs" "$WIN_STAGE/hotkey-helper/"
cp -R "$EXT_SRC/." "$WIN_STAGE/extension/"
rm -f \
  "$WIN_STAGE/extension/binaries/yt-dlp" \
  "$WIN_STAGE/extension/binaries/ffmpeg" \
  "$WIN_STAGE/extension/binaries/ffprobe" \
  "$WIN_STAGE/extension/binaries/node" \
  "$WIN_STAGE/extension/binaries/dowstream-hotkey" \
  "$WIN_STAGE/extension/binaries/.gitkeep"
find "$WIN_STAGE" \( -name "._*" -o -name ".DS_Store" \) -delete 2>/dev/null || true
rm -f "$DIST_DIR/$WIN_ZIP_NAME"
(cd "$WORK_DIR/win-stage" && zip -rq "$DIST_DIR/$WIN_ZIP_NAME" SwiftEdit-Win-Installer)

echo "==> Verifying .pkg payload..."
pkgutil --payload-files "$DIST_DIR/$PKG_NAME" | head -n 25

echo "Done! Output artifacts:"
ls -lh "$DIST_DIR/$PKG_NAME" "$DIST_DIR/$DMG_NAME" "$DIST_DIR/$WIN_ZIP_NAME"

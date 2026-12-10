#!/bin/bash
set -euo pipefail
export COPYFILE_DISABLE=1

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
EXT_SRC="$ROOT_DIR/extension"
SCRIPTS_DIR="$ROOT_DIR/installer/scripts"
README_SRC="$ROOT_DIR/installer/Read Me.txt"
DIST_DIR="$ROOT_DIR/dist"

APP_VERSION="1.0.0"
PKG_ID="com.dowstream.premiere.pkg"
PKG_NAME="Install DowStream.pkg"
DMG_NAME="DowStream-${APP_VERSION}-Mac-Installer.dmg"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/dowstream-build.XXXXXX")"
PAYLOAD_DIR="$WORK_DIR/payload"
DMG_STAGE="$WORK_DIR/dmg-stage"
DEST_EXT="$PAYLOAD_DIR/Library/Application Support/Adobe/CEP/extensions/com.dowstream.premiere"

cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

mkdir -p "$DEST_EXT" "$DMG_STAGE" "$DIST_DIR"

echo "==> Staging CEP extension files..."
cp -R "$EXT_SRC/." "$DEST_EXT/"
rm -f "$DEST_EXT/binaries/.gitkeep"
find "$PAYLOAD_DIR" -name "._*" -delete 2>/dev/null || true

if [ -d "$DEST_EXT/binaries" ]; then
  chmod +x "$DEST_EXT/binaries/"* 2>/dev/null || true
fi
chmod +x "$SCRIPTS_DIR/postinstall"

echo "==> Building macOS package: $PKG_NAME"
pkgbuild \
  --root "$PAYLOAD_DIR" \
  --scripts "$SCRIPTS_DIR" \
  --identifier "$PKG_ID" \
  --version "$APP_VERSION" \
  --install-location "/" \
  "$DIST_DIR/$PKG_NAME"

echo "==> Preparing DMG stage..."
cp "$DIST_DIR/$PKG_NAME" "$DMG_STAGE/$PKG_NAME"
cp "$README_SRC" "$DMG_STAGE/Read Me.txt"

echo "==> Creating DMG: $DMG_NAME"
rm -f "$DIST_DIR/$DMG_NAME"
hdiutil create \
  -volname "DowStream Installer" \
  -srcfolder "$DMG_STAGE" \
  -ov \
  -format UDZO \
  "$DIST_DIR/$DMG_NAME"

echo "==> Verifying .pkg payload..."
pkgutil --payload-files "$DIST_DIR/$PKG_NAME" | head -n 25

echo "Done! Output artifacts:"
ls -lh "$DIST_DIR/$PKG_NAME" "$DIST_DIR/$DMG_NAME"

#!/usr/bin/env bash
# Package LinkR2 as a standalone macOS .app and .dmg (pure Rust, zero Node sidecar).
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(node -p "require('./package.json').version")
ARCH=$(uname -m)
APP_NAME="LinkR2"
BUNDLE_DIR="src-tauri/target/release/bundle"
APP_PATH="${BUNDLE_DIR}/macos/${APP_NAME}.app"
DMG_STAGING="${BUNDLE_DIR}/dmg-staging"
DMG_PATH="${BUNDLE_DIR}/dmg/${APP_NAME}_${VERSION}_${ARCH}.dmg"

echo "==> 1/4 Building frontend dist/..."
npm run build

echo "==> 2/4 Building Rust release binary..."
(cd src-tauri && cargo build --release --bin r2-lab-desktop)

echo "==> 3/4 Assembling ${APP_PATH}..."
rm -rf "${APP_PATH}" "${DMG_STAGING}" "${DMG_PATH}"
mkdir -p "${APP_PATH}/Contents/MacOS" "${APP_PATH}/Contents/Resources/dist" "${BUNDLE_DIR}/dmg"

cp "src-tauri/target/release/r2-lab-desktop" "${APP_PATH}/Contents/MacOS/${APP_NAME}"
chmod +x "${APP_PATH}/Contents/MacOS/${APP_NAME}"
cp "src-tauri/icons/icon.icns" "${APP_PATH}/Contents/Resources/icon.icns"
cp -R dist/. "${APP_PATH}/Contents/Resources/dist/"

cat > "${APP_PATH}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleExecutable</key>
  <string>${APP_NAME}</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>CFBundleIdentifier</key>
  <string>com.linkr2.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>CFBundleDocumentTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeName</key>
      <string>Uploadable File</string>
      <key>CFBundleTypeRole</key>
      <string>Viewer</string>
      <key>LSHandlerRank</key>
      <string>Alternate</string>
      <key>LSItemContentTypes</key>
      <array>
        <string>public.image</string>
        <string>public.data</string>
        <string>public.item</string>
      </array>
    </dict>
  </array>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSFaceIDUsageDescription</key>
  <string>LinkR2 使用 Touch ID 解锁本机加密凭据。</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
EOF

# Ad-hoc sign so macOS Gatekeeper / local launch runs smoothly.
codesign --force --deep --sign - "${APP_PATH}" 2>/dev/null || true

echo "==> 4/4 Creating ${DMG_PATH}..."
mkdir -p "${DMG_STAGING}"
cp -R "${APP_PATH}" "${DMG_STAGING}/"
ln -s /Applications "${DMG_STAGING}/Applications"
if ! hdiutil create -volname "${APP_NAME}" -srcfolder "${DMG_STAGING}" -ov -format UDZO "${DMG_PATH}" >/dev/null; then
  # Some macOS/sandbox environments deny hdiutil's privileges to create a new
  # filesystem on a loopback device. A UDF image needs no privileged mount and,
  # unlike a HFS+ hybrid image, does not add FinderInfo xattrs to the app—those
  # would invalidate its code signature and make macOS report it as damaged.
  echo "    hdiutil create unavailable; falling back to UDF/UDZO DMG..."
  FALLBACK_ISO="${DMG_PATH}.iso"
  rm -f "${FALLBACK_ISO}" "${DMG_PATH}"
  hdiutil makehybrid -udf -udf-version 1.50 \
    -udf-volume-name "${APP_NAME}" \
    -default-volume-name "${APP_NAME}" \
    -o "${FALLBACK_ISO}" "${DMG_STAGING}" >/dev/null
  hdiutil convert "${FALLBACK_ISO}" -format UDZO -ov -o "${DMG_PATH}" >/dev/null
  rm -f "${FALLBACK_ISO}"
fi
rm -rf "${DMG_STAGING}"

echo ""
echo "Done!"
du -sh "${APP_PATH}" "${DMG_PATH}"

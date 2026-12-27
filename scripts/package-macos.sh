#!/usr/bin/env bash
# Package LinkR2 as a standalone macOS .app and .dmg.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(node -p "require('./package.json').version")
ARCH=$(uname -m)
APP_NAME="LinkR2"
BUNDLE_DIR="src-tauri/target/release/bundle"
if [ "${LINKR2_SEPARATE_BUILD:-0}" = 1 ]; then
  BUNDLE_DIR="${BUNDLE_DIR}/${VERSION}"
fi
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
codesign --force --deep --sign - "${APP_PATH}"
codesign --verify --deep --strict "${APP_PATH}"

ARTIFACT_PATH="${DMG_PATH}"
echo "==> 4/4 Creating ${DMG_PATH}..."
DMG_BG_TIFF="src-tauri/icons/dmg-background.tiff"
if [ ! -f "$DMG_BG_TIFF" ] && [ -f "scripts/generate-dmg-bg.mjs" ]; then
  # Reuse the bundled background without overwriting local design assets.
  node scripts/generate-dmg-bg.mjs >/dev/null 2>&1 || true
fi

mkdir -p "${DMG_STAGING}"
cp -R "${APP_PATH}" "${DMG_STAGING}/"
ln -s /Applications "${DMG_STAGING}/Applications"

if [ -f "${DMG_BG_TIFF}" ]; then
  mkdir -p "${DMG_STAGING}/.background"
  cp "${DMG_BG_TIFF}" "${DMG_STAGING}/.background/background.tiff"
fi
if [ -f "src-tauri/icons/icon.icns" ]; then
  cp "src-tauri/icons/icon.icns" "${DMG_STAGING}/.VolumeIcon.icns"
fi

DMG_RW_PATH="${BUNDLE_DIR}/dmg/${APP_NAME}_${VERSION}_${ARCH}.rw.dmg"
rm -f "${DMG_RW_PATH}" "${DMG_PATH}"
STAGING_KB=$(du -sk "${DMG_STAGING}" | awk '{print $1}')
DMG_SIZE_MB=$(( (STAGING_KB / 1024) + 32 ))

create_styled_dmg() {
  local attach_out device mount_dir
  hdiutil create \
    -volname "${APP_NAME}" \
    -srcfolder "${DMG_STAGING}" \
    -size "${DMG_SIZE_MB}m" \
    -ov -format UDRW -fs HFS+ \
    "${DMG_RW_PATH}" >/dev/null || return 1

  attach_out=$(hdiutil attach -readwrite -noverify -noautoopen "${DMG_RW_PATH}") || return 1
  device=$(echo "${attach_out}" | awk '/^\/dev\// { print $1; exit }')
  mount_dir=$(echo "${attach_out}" | awk -F'\t' '/\/Volumes\// { print $NF; exit }')

  if [ -z "${device}" ] || [ -z "${mount_dir}" ]; then
    rm -f "${DMG_RW_PATH}"
    return 1
  fi

  # Write Finder `.DS_Store` (window bounds, Retina background alias, and icon coordinates)
  # directly without Finder AppleScript/TCC prompts.
  if [ -f "${mount_dir}/.background/background.tiff" ] && [ -f "scripts/write-dmg-dsstore.mjs" ]; then
    node scripts/write-dmg-dsstore.mjs \
      --mount "${mount_dir}" \
      --volname "${APP_NAME}" \
      --app "${APP_NAME}.app" \
      --background ".background/background.tiff" >/dev/null
  fi

  # Apply custom volume icon & hide .background folder when SetFile is present.
  if command -v SetFile >/dev/null 2>&1; then
    if [ -f "${mount_dir}/.VolumeIcon.icns" ]; then
      SetFile -c icnC "${mount_dir}/.VolumeIcon.icns" 2>/dev/null || true
      SetFile -a C "${mount_dir}" 2>/dev/null || true
    fi
    if [ -d "${mount_dir}/.background" ]; then
      SetFile -a V "${mount_dir}/.background" 2>/dev/null || true
    fi
  fi

  chmod -Rf go-w "${mount_dir}" 2>/dev/null || true
  sync
  sleep 1
  hdiutil detach "${device}" >/dev/null 2>&1 || hdiutil detach -force "${device}" >/dev/null
  hdiutil convert "${DMG_RW_PATH}" -format UDZO -imagekey zlib-level=9 -ov -o "${DMG_PATH}" >/dev/null || return 1
  rm -f "${DMG_RW_PATH}"
}

if ! create_styled_dmg; then
  # Some macOS/sandbox environments deny hdiutil's privileges to create a new
  # filesystem on a loopback device. The HFS/UDF fallback images either add
  # FinderInfo to the app (breaking its signature) or expose an unresolvable
  # Applications shortcut. A plain zip preserves the signed bundle; the user
  # unzips it and drags LinkR2.app to Applications.
  echo "    hdiutil create unavailable; falling back to ZIP distribution..."
  ZIP_PATH="${BUNDLE_DIR}/${APP_NAME}_${VERSION}_${ARCH}.zip"
  rm -f "${DMG_RW_PATH}" "${DMG_PATH}" "${ZIP_PATH}"
  ditto -c -k --sequesterRsrc --keepParent "${APP_PATH}" "${ZIP_PATH}" >/dev/null
  ARTIFACT_PATH="${ZIP_PATH}"
fi
rm -rf "${DMG_STAGING}"

echo ""
echo "Done!"
du -sh "${APP_PATH}" "${ARTIFACT_PATH}"

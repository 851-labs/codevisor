set -eu
node scripts/chromium-artifact.mjs arm64
export TARGET_BUILD_DIR="$PWD/build/cef" CONFIGURATION=Debug
export ARCHS=arm64
export FRAMEWORKS_FOLDER_PATH=$PRODUCT_NAME.app/Contents/Frameworks
export UNLOCALIZED_RESOURCES_FOLDER_PATH=$PRODUCT_NAME.app/Contents/Resources
export DERIVED_FILE_DIR="$PWD/build/cef/derived"
mkdir -p "$TARGET_BUILD_DIR/$PRODUCT_NAME.app/Contents/MacOS"
node scripts/embed-chromium.mjs
cat >build/cef/$PRODUCT_NAME.app/Contents/Info.plist <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>$PRODUCT_NAME</string>
<key>CFBundleIdentifier</key><string>$PRODUCT_BUNDLE_IDENTIFIER</string>
<key>CFBundleName</key><string>$PRODUCT_NAME</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST

for helper in "$TARGET_BUILD_DIR/$FRAMEWORKS_FOLDER_PATH/"*.app; do
    codesign -f -s - --timestamp=none "$helper"
done

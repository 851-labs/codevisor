set -eu
node scripts/chromium-artifact.mjs arm64
export TARGET_BUILD_DIR="$PWD/build/cef" PRODUCT_NAME="CodevisorProbe" CONFIGURATION=Debug
export ARCHS=arm64 PRODUCT_BUNDLE_IDENTIFIER=org.codevisor.disposable.CEFProbe
export FRAMEWORKS_FOLDER_PATH=CodevisorProbe.app/Contents/Frameworks
export UNLOCALIZED_RESOURCES_FOLDER_PATH=CodevisorProbe.app/Contents/Resources
export DERIVED_FILE_DIR="$PWD/build/cef/derived"
mkdir -p "$TARGET_BUILD_DIR/CodevisorProbe.app/Contents/MacOS"
node scripts/embed-chromium.mjs
cat >build/cef/CodevisorProbe.app/Contents/Info.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>CodevisorProbe</string>
<key>CFBundleIdentifier</key><string>org.codevisor.disposable.CEFProbe</string>
<key>CFBundleName</key><string>CodevisorProbe</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST

for helper in "$TARGET_BUILD_DIR/$FRAMEWORKS_FOLDER_PATH/"*.app; do
    codesign -f -s - --timestamp=none "$helper"
done
sdk=apps/macos/Frameworks/Chromium/arm64
source=apps/macos/Codevisor/Chromium
tests=packages/blood/scripts/browser
host=apps/client/web_host/mac
for file in ChromiumRuntime ChromiumBridge ChromiumMallocZone ChromiumFavicon; do
    xcrun clang++ -std=c++20 -mmacosx-version-min=14 -Os -fobjc-arc -isystem "$sdk/sdk" -c "$source/$file.mm" -o "build/cef/$file.o"
done
for file in "$host/page.mm" "$tests/probe.mm"; do
    xcrun clang++ -std=c++20 -mmacosx-version-min=14 -Os -fobjc-arc -I "$host" -I "$source" -c "$file" -o "build/cef/$(basename "$file" .mm).o"
done
bundle=build/cef/CodevisorProbe.app
xcrun swiftc -target arm64-apple-macos14 -parse-as-library -Osize -import-objc-header "$source/ChromiumBridge.h" \
 "$source/ChromiumBrowserConnection.swift" "$tests/Seed.swift" build/cef/probe.o build/cef/page.o build/cef/Chromium*.o \
 -Xlinker -needed_library -Xlinker "$sdk/CodevisorBrowserStorage.dylib" -Xlinker -rpath -Xlinker @executable_path/../Frameworks \
 "$sdk/libcef_dll_wrapper.a" -lc++ -framework AppKit -framework Security -framework ImageIO -framework QuartzCore \
 -o "$bundle/Contents/MacOS/CodevisorProbe"
codesign -f -s - --timestamp=none "$bundle"
node "$tests/profile.mjs"
du -Ask "$bundle/Contents/Frameworks" "$bundle/Contents/Resources"
ditto -c -k --keepParent "$bundle" build/cef/CodevisorProbe.zip
stat -f "%z bytes in %N" "$bundle/Contents/MacOS/CodevisorProbe" build/cef/CodevisorProbe.zip
rm build/cef/CodevisorProbe.zip

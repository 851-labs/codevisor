set -eu
export PRODUCT_NAME=CodevisorProbe PRODUCT_BUNDLE_IDENTIFIER=org.codevisor.disposable.CEFProbe
. packages/blood/scripts/browser/embed.sh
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
xcrun clang -std=c23 -fobjc-arc -Os -DWEB_ENGINE -DWEB_PROFILE_PROBE -mmacosx-version-min=14 \
    -isystem "$sdk/sdk" packages/blood/webview/mac/page.m "$tests/child.m" \
    -framework AppKit -framework ImageIO -framework CoreGraphics -o build/cef/adapter
node "$tests/profile.mjs"
du -Ask "$bundle/Contents/Frameworks" "$bundle/Contents/Resources"
ditto -c -k --keepParent "$bundle" build/cef/CodevisorProbe.zip
stat -f "%z bytes in %N" "$bundle/Contents/MacOS/CodevisorProbe" build/cef/CodevisorProbe.zip
rm build/cef/CodevisorProbe.zip

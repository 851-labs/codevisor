# Embed the same Chromium framework and helpers used by the Swift client.
# Arguments are an unsigned .app and its bundle identifier. Sign the app after this step.
set -eu
app=$1
name=$(basename "$app" .app)
arch=$(uname -m)
export TARGET_BUILD_DIR="$(cd "$(dirname "$app")" && pwd)" PRODUCT_NAME="$name" CONFIGURATION=Release
export ARCHS="$arch" PRODUCT_BUNDLE_IDENTIFIER="$2"
export FRAMEWORKS_FOLDER_PATH="$name.app/Contents/Frameworks"
export UNLOCALIZED_RESOURCES_FOLDER_PATH="$name.app/Contents/Resources"
export DERIVED_FILE_DIR="$PWD/build/cef/derived"
node scripts/chromium-artifact.mjs "$arch"
node scripts/embed-chromium.mjs
for helper in "$app/Contents/Frameworks/"*.app; do
    codesign --force --sign "${EXPANDED_CODE_SIGN_IDENTITY:--}" --options runtime --timestamp=none \
        --entitlements apps/macos/ChromiumHelper/entitlements.plist "$helper"
done
sdk="apps/macos/Frameworks/Chromium/$arch"
source=apps/macos/Codevisor/Chromium
host=apps/client/web_host/mac
mkdir -p "$app/Contents/MacOS"
xcrun clang++ -dynamiclib -std=c++20 -mmacosx-version-min=14 -Os -fobjc-arc -isystem "$sdk/sdk" -I "$source" \
 "$host/runtime.mm" "$host/page.mm" "$source/ChromiumBridge.mm" "$source/ChromiumRuntime.mm" \
 "$source/ChromiumMallocZone.mm" "$source/ChromiumFavicon.mm" \
 -Wl,-needed_library,"$sdk/CodevisorBrowserStorage.dylib" -Wl,-rpath,@executable_path/../Frameworks \
 "$sdk/libcef_dll_wrapper.a" -framework AppKit -framework Security -framework ImageIO -framework QuartzCore \
 -framework CoreVideo -framework CoreGraphics -o "$app/Contents/MacOS/libCodevisorPages.dylib"

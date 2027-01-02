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
if [ -f "$app/Contents/Resources/AppIcon.icns" ]; then
    for helper in "$app/Contents/Frameworks/"*.app; do
        mkdir -p "$helper/Contents/Resources"
        cp "$app/Contents/Resources/AppIcon.icns" "$helper/Contents/Resources/"
    done
fi
sdk="apps/macos/Frameworks/Chromium/$arch"
requirement=$(node --input-type=module -e '
    import { DESIGNATED_REQUIREMENT } from "./scripts/release/blood-app/identity.mjs"
    console.log(JSON.stringify(DESIGNATED_REQUIREMENT))
')
xcrun clang "-DWEB_RELEASE_REQUIREMENT=$requirement" -framework Security -std=c23 -fobjc-arc -Os -DWEB_ENGINE -dynamiclib -mmacosx-version-min=14 \
    -isystem "$sdk/sdk" packages/blood/webview/mac/page.m -framework ImageIO -framework CoreGraphics \
    -framework AppKit -o "$app/Contents/Frameworks/WebPage.dylib"

# Development bundle. Share the SDK, helper builds and signed framework with the Swift app.
set -eu
export PRODUCT_NAME=CodevisorClient PRODUCT_BUNDLE_IDENTIFIER=org.codevisor.disposable.Client
. packages/blood/scripts/browser/embed.sh
bundle="$TARGET_BUILD_DIR/$PRODUCT_NAME.app"
frameworks="$TARGET_BUILD_DIR/$FRAMEWORKS_FOLDER_PATH"
xcrun clang -std=c23 -fobjc-arc -Os -DWEB_ENGINE -dynamiclib -mmacosx-version-min=14 \
    -isystem apps/macos/Frameworks/Chromium/arm64/sdk packages/blood/webview/mac/page.m \
    -framework ImageIO -framework CoreGraphics -framework AppKit -o "$frameworks/WebPage.dylib"
codesign -f -s - --timestamp=none "$frameworks/WebPage.dylib"
for library in libscreen_channel.dylib libCodevisorMacHost.dylib; do
    if [ -f "build/$library" ]; then cp -c "build/$library" "$bundle/Contents/MacOS/$library"; fi
done
node packages/blood/scripts/browser/model-viewer.mjs "$bundle/Contents/Resources"
cp -c build/client "$bundle/Contents/MacOS/$PRODUCT_NAME"
codesign -f -s - --timestamp=none "$bundle"

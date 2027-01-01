set -eu
export PRODUCT_NAME=CodevisorProbe PRODUCT_BUNDLE_IDENTIFIER=org.codevisor.disposable.CEFProbe
. packages/blood/scripts/browser/embed.sh
bundle=build/cef/CodevisorProbe.app
exe="$bundle/Contents/MacOS/CodevisorProbe"
xcrun clang -std=c23 -fobjc-arc -Os -DWEB_ENGINE -mmacosx-version-min=14 \
    -isystem apps/macos/Frameworks/Chromium/arm64/sdk packages/blood/webview/mac/page.m \
    packages/blood/scripts/browser/child.m -framework AppKit -framework ImageIO -framework CoreGraphics -o "$exe"
codesign -f -s - --timestamp=none "$bundle"
home=$(mktemp -d "${TMPDIR:-/tmp}/browser-fixture-XXXXXX")
trap 'rm -rf "$home"' EXIT
HOME="$home" CFFIXED_USER_HOME="$home" TMPDIR="$home/" MallocNanoZone=0 "$exe"

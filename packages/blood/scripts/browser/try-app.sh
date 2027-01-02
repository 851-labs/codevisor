# Opens pages in the Chromium of a packaged app, through its own WebPage.dylib and helpers, with the app's signature.
# Arguments are the .app and a certificate, - for none or nothing for ours. The app itself stays as it is.
set -eu
app=$1 identity=${2:-}
home=$(mktemp -d "${TMPDIR:-/tmp}/browser-fixture-XXXXXX")
# Chromium's helpers write for a moment after the app has ended.
trap 'rm -rf "$home" 2>/dev/null || { sleep 2; rm -rf "$home"; }' EXIT
copy="$home/Codevisor.app"
cp -cR "$app" "$copy"
mkdir -p build/cef
xcrun clang -std=c23 -fobjc-arc -Os -mmacosx-version-min=14 packages/blood/webview/mac/page.m \
    packages/blood/scripts/browser/child.m -framework AppKit -framework ImageIO -framework CoreGraphics \
    -o "$copy/Contents/MacOS/Codevisor"
node scripts/release/blood-app/sign.mjs "$copy" ${identity:+"$identity"}
# With our signature it would want the Swift app's profiles and their keys, as the app itself does.
HOME="$home" CFFIXED_USER_HOME="$home" TMPDIR="$home/" MallocNanoZone=0 \
    "$copy/Contents/MacOS/Codevisor" --use-mock-keychain
echo "Pages open in $app"

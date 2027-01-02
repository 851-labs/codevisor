#!/bin/sh
# Changes the sound devices under an open call. Needs a Mac whose only microphone and speaker is a virtual cable, such as
# BlackHole, and refuses any other. macOS asks for the microphone, so somebody has to allow it on the screen.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
app=$(mktemp -d)/VoiceDeviceTest.app
mkdir -p "$app/Contents/MacOS"
xcrun clang -fobjc-arc -Wall -Werror -Wno-unused-parameter "$here/device.m" "$here/test.m" -o "$app/Contents/MacOS/VoiceDeviceTest" \
    -framework AppKit -framework AVFoundation -framework AudioToolbox -framework CoreAudio
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>VoiceDeviceTest</string>
<key>CFBundleIdentifier</key><string>dev.codevisor.VoiceDeviceTest</string>
<key>NSMicrophoneUsageDescription</key><string>Checks that a call goes on when the sound devices change.</string>
</dict></plist>
PLIST
codesign --sign - --force "$app" 2>/dev/null
open -W -n "$app" --stdout "$app/../out" --stderr "$app/../out" || true
cat "$app/../out"
grep -q '^0 failed' "$app/../out"

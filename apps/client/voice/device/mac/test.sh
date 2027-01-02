#!/bin/sh
# Changes the sound devices under an open call. Needs a Mac with two virtual cables, such as BlackHole 2ch and 16ch, one of
# them as the microphone and the speaker, and refuses any other: nothing may come from a real microphone. macOS asks for the
# microphone, so somebody has to allow it on the screen.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
app=$(mktemp -d)/VoiceDeviceTest.app
mkdir -p "$app/Contents/MacOS"
xcrun clang -fobjc-arc -Wall -Werror -Wno-unused-parameter "$here/device.m" "$here/test.m" -o "$app/Contents/MacOS/VoiceDeviceTest" \
    -framework AppKit -framework AVFoundation -framework AudioToolbox -framework CoreAudio
say -o "$app/../speech.aiff" \
    "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen"
# The echo canceller listens to the first channel, and a player puts a single one in the middle of a device with many.
afconvert -f WAVE -d LEI16@48000 -c 2 "$app/../speech.aiff" "$app/../speech.wav"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>VoiceDeviceTest</string>
<key>CFBundleIdentifier</key><string>dev.codevisor.VoiceDeviceTest</string>
<key>Speech</key><string>$(dirname "$app")/speech.wav</string>
<key>NSMicrophoneUsageDescription</key><string>Checks that a call goes on when the sound devices change.</string>
</dict></plist>
PLIST
codesign --sign - --force "$app" 2>/dev/null
open -W -n "$app" --stdout "$app/../out" --stderr "$app/../out" || true
cat "$app/../out"
grep -q '^0 failed' "$app/../out"

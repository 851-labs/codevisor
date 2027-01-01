# Opens the window of a packaged client with made-up content, in a home folder of its own, and expects a picture of it.
# The argument is its program.
set -eu
program=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
home=$(mktemp -d)
trap 'rm -rf "$home"' EXIT
mkdir -p "$home/Local" "$home/Roaming"
cd "$home"
HOME="$home" CFFIXED_USER_HOME="$home" USERPROFILE="$home" LOCALAPPDATA="$home/Local" APPDATA="$home/Roaming" \
    "$program" --samples --headless --cache "$home/cache" --shot window
picture=$(find "$home" -name 'window.png' -size +10k | head -1)
if [ -z "$picture" ]; then echo "try-window: there is no picture of the window" >&2; exit 1; fi
echo "The window of $program opens"

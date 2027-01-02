#!/bin/sh
# Installs what `./b package` made on a fresh system and looks at it there: every library is found, a window opens, also
# with OpenGL where there is no Vulkan driver, the pictures are those that we approved, and its server works and goes as
# try-servers.sh says. It is for a container that gives root and has nothing on it yet:
#
#   docker run --rm -v "$PWD:/repo:ro" fedora:latest sh /repo/packages/blood/scripts/linux/try-package.sh
#
# With TRY_KEEP it leaves what it saw in that folder.
set -eu
repo=$(cd "$(dirname "$0")/../../../.." && pwd)
packages=$repo/build/packages
echo "On $(. /etc/os-release && echo "$PRETTY_NAME")"
# With a graphics driver without a GPU, and a screen that nobody sees.
if command -v apt-get >/dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get -qq update
    apt-get -qq install -y --no-install-recommends "$packages"/*.deb libegl1 libegl-mesa0 mesa-vulkan-drivers openssl xvfb >/dev/null
elif command -v dnf >/dev/null; then
    dnf -qy install --setopt=install_weak_deps=False "$packages"/*.rpm mesa-dri-drivers mesa-libEGL mesa-vulkan-drivers openssl xorg-x11-server-Xvfb >/dev/null
elif command -v zypper >/dev/null; then
    zypper -qn refresh >/dev/null
    zypper -qn --no-gpg-checks install --no-recommends "$packages"/*.rpm libvulkan_lvp Mesa-dri Mesa-libEGL1 openssl xorg-x11-server-Xvfb >/dev/null
elif command -v pacman >/dev/null; then
    pacman -Syu --noconfirm --noprogressbar >/dev/null
    pacman -U --noconfirm --noprogressbar "$packages"/*.pkg.tar.zst >/dev/null
    pacman -S --noconfirm --noprogressbar mesa openssl vulkan-swrast xorg-server-xvfb >/dev/null
else
    echo "try-package: no package manager that we have a package for" >&2
    exit 2
fi
app=/usr/lib/codevisor/app/bin/codevisor-app
for binary in codevisor-app libscreen_channel.so codevisor-server codevisor-terminal-proxy node ffmpeg browser/codevisor-browser browser/libcef.so; do
    test -s "/usr/lib/codevisor/app/bin/$binary"
done
# Without either of these the app never updates itself, and says nothing about it.
test -x /usr/lib/codevisor/app/libexec/codevisor-update || { echo "try-package: the package has no updater" >&2; exit 1; }
# Web pages run in a sandbox, which needs this helper on some systems, with the rights of root.
# Chromium looks for it beside its program only.
if [ "$(stat -L -c '%u %a' /usr/lib/codevisor/app/bin/browser/chrome-sandbox)" != "0 4755" ]; then echo "try-package: the sandbox of the web pages has no rights" >&2; exit 1; fi
key=$(grep -A1 '<key>SUPublicEDKey</key>' "$repo/apps/macos/Info.plist" | sed -n 's|.*<string>\(.*\)</string>.*|\1|p')
if [ -z "$key" ] || ! grep -qF "\"updateKey\":\"$key\"" /usr/lib/codevisor/app/BUILD.json; then
    echo "try-package: BUILD.json doesn't have the key of the update feed" >&2
    exit 1
fi
# Signing in to the account ends with a link that the browser opens with the app.
if ! grep -q '^x-scheme-handler/codevisor=.*dev.codevisor.Codevisor.desktop' /usr/share/applications/mimeinfo.cache; then
    echo "try-package: nothing opens codevisor:// links" >&2
    exit 1
fi
# Scripts and programs without libraries have none to miss.
find /usr/lib/codevisor -type f \( -perm -100 -o -name '*.so' -o -name '*.node' \) | while read -r binary; do
    if ldd "$binary" 2>/dev/null | grep "not found"; then echo "try-package: $binary misses that" >&2; exit 1; fi
done

# The client opens some libraries only when it needs them, and ldd doesn't know those.
known=$(PATH="$PATH:/sbin:/usr/sbin" ldconfig -p)
for library in $(grep -rhoE 'dlopen\("lib[^"]*\.so[^"]*"' --include='*.c' --include='*.h' "$repo/apps/client" "$repo/packages/blood" | cut -d'"' -f2 | sort -u); do
    case "$library" in libscreen_channel.so) continue ;; esac
    if ! echo "$known" | grep -q "$library "; then echo "try-package: nothing brings $library" >&2; exit 1; fi
done

work=$(mktemp -d)
cd "$work"
export HOME="$work" XDG_RUNTIME_DIR="$work" UI_GPU=software
Xvfb :57 -ac -screen 0 1400x900x24 >/dev/null 2>&1 &
screen=$!
first=
leave() {
    kill $screen $first
    if [ -n "${TRY_KEEP:-}" ] && [ -d "$work/build" ]; then
        chmod -R a+rX "$work/build"
        cp -r "$work/build/." "$TRY_KEEP/"
    fi
    rm -rf "$work"
}
trap leave EXIT
tries=0
until [ -S /tmp/.X11-unix/X57 ]; do
    tries=$((tries + 1))
    if [ $tries = 100 ]; then echo "try-package: Xvfb didn't start" >&2; exit 1; fi
    sleep 0.1
done
export DISPLAY=:57
timeout 60 codevisor-app --shot vulkan
VK_DRIVER_FILES=/nowhere.json timeout 60 codevisor-app --shot opengl
for shot in vulkan opengl; do
    if [ ! -s "build/shots/$shot.png" ]; then echo "try-package: the window wasn't captured with $shot" >&2; exit 1; fi
done

# The web pages, without their sandbox, which no container allows. The service job of check-client-blood-linux.yml has it.
# Chromium makes folders beside its program for root, so somebody else tries it.
pages=$(mktemp -d)
install -m 755 "$packages/page-test" "$pages/page-test"
ln -s /usr/lib/codevisor/app/bin/browser "$pages/browser"
chown -R nobody "$pages"
runuser -u nobody -- env HOME="$pages" XDG_RUNTIME_DIR="$pages" CODEVISOR_BROWSER_NO_SANDBOX=1 timeout 120 "$pages/page-test"
rm -r "$pages"

# The installed app runs once: a second start ends by itself, and the first goes on.
codevisor-app &
first=$!
tries=0
until ls "$work"/.cache/codevisor/*.lock >/dev/null 2>&1; do
    tries=$((tries + 1))
    if [ $tries = 100 ]; then echo "try-package: the installed app didn't start" >&2; exit 1; fi
    sleep 0.1
done
if ! timeout 60 codevisor-app; then echo "try-package: a second copy of the app runs" >&2; exit 1; fi
if ! kill $first; then echo "try-package: the first copy of the app ended" >&2; exit 1; fi
# It hears the signal, saves and ends by itself.
if ! wait $first; then echo "try-package: SIGTERM ended the app before it could save" >&2; exit 1; fi
first=

ln -s "$repo/apps" apps
. "$repo/packages/blood/scripts/linux/fonts.sh"
fonts_from "$packages/fonts"
# A picture that differs is told at the end, so that the servers have their turn.
pictures=0
"$app" --pictures || pictures=$?
sh "$repo/packages/blood/scripts/linux/try-servers.sh"
exit $pictures

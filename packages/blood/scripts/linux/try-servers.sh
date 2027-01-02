#!/bin/sh
# Opens the installed app as several people and removes the package again. Ann has nothing else. Her server comes with
# the first window, outlives it, listens to the command codevisor, and goes with the package. Ben runs a server of his
# own, which nobody may touch. Dora's app takes a newer version from a made-up feed and leaves it again, as in Settings.
# Then it takes the next one, and one that crashes, which gives its place back. Ben's app takes one too, beside his
# server, and then that server takes one and comes back from one that crashes. Then the system updates the package,
# while Emma's agent works with a message in its queue and a program runs in Finn's terminal. Her chat pauses and goes
# on with the new version. Nobody touches his server until the program is over and he opens the app again. The versions
# that the apps took go with the package. The package gets the made-up key of that feed first. With systemd there is
# Cleo too, whose own server is a unit that isn't running. It is updated the same way.
#
# Needs root, the package, openssl, a screen in DISPLAY, and a computer where nobody has these names. try-server.mjs,
# try-update.mjs and try-system-update.mjs have the steps.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
tools=$(mktemp -d)
chmod 755 "$tools"
# The steps after the removal need it too.
cp /usr/lib/codevisor/app/bin/node "$tools/node"
for file in scripts/release/sign-sparkle-update.mjs scripts/release/blood-app/update-feed.mjs packages/blood/scripts/linux/try-person.mjs packages/blood/scripts/linux/try-server.mjs packages/blood/scripts/linux/try-feed.mjs packages/blood/scripts/linux/try-update.mjs packages/blood/scripts/linux/try-system-update.mjs apps/server-conformance/runner/fake-codex.mjs apps/server-conformance/runner/playing.mjs apps/server-conformance/runner/codex-scripts.mjs; do
    mkdir -p "$tools/$(dirname $file)"
    cp "$here/../../../../$file" "$tools/$file"
done
"$tools/node" "$here/try-key.mjs" "$tools"
chmod -R a+rX "$tools"
# Not as root, who may not look into other people's processes in a container.
as() { runuser -u "$1" -- "$tools/node" "$tools/packages/blood/scripts/linux/$2" ${3:-}; }
step() { as "$2" try-server.mjs "$1"; }

people="ann ben dora emma finn"
systemd=
if [ -d /run/systemd/system ]; then
    people="ann ben dora emma finn cleo"
    systemd=systemd
fi
for person in $people; do
    useradd -m "$person"
    if [ -n "$systemd" ]; then loginctl enable-linger "$person"; fi
done
for person in $people; do
    case $person in ann | dora | emma | finn) continue ;; esac
    home=$(getent passwd "$person" | cut -d: -f6)
    runuser -u "$person" -- mkdir "$home/.codevisor"
    runuser -u "$person" -- cp -r /usr/lib/codevisor/package "$home/.codevisor/server"
done

step first ann
step again ann
step terminal ann
step own ben
if [ -n "$systemd" ]; then step unit cleo; fi
as dora try-update.mjs update
as ben try-update.mjs keep-own
as ben try-update.mjs own-server
if [ -n "$systemd" ]; then as cleo try-update.mjs own-server; fi

# What a package manager does for an update, with the real script of the package. Only the number of the version is new.
update_by_system() {
    (
        cd /usr/lib/codevisor
        cp -a package next
        rm next/BUILD.json
        sed "s/\"buildNumber\":[0-9]*/\"buildNumber\":$1/" package/BUILD.json >next/BUILD.json
        rm -rf package
        mv next package
        ln -sfn package app
        cat "$here/people.sh" "$here/installed.sh" | sh -s configure 0
    )
}
as emma try-system-update.mjs work
as finn try-system-update.mjs hold
update_by_system 100
as emma try-system-update.mjs changed
as finn try-system-update.mjs held
as finn try-system-update.mjs later
update_by_system 101
if [ "$(ls /usr/lib/codevisor/versions)" != 101 ]; then echo "try-servers: older versions stay: $(ls /usr/lib/codevisor/versions)" >&2; exit 1; fi

if command -v apt-get >/dev/null; then apt-get -qq remove -y codevisor >/dev/null
elif command -v dnf >/dev/null; then dnf -qy remove codevisor >/dev/null
elif command -v zypper >/dev/null; then zypper -qn remove codevisor >/dev/null
else pacman -R --noconfirm --noprogressbar codevisor >/dev/null; fi

step removed ann
step forgotten dora
step forgotten ben
step kept ben
if [ -n "$systemd" ]; then step kept cleo; fi
rm -rf "$tools"

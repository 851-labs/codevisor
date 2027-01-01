# What the package does with the servers that it runs for people. package.mjs puts this in front of installed.sh and
# removed.sh. Each person who opened the app has one: the unit of their own systemd, or a process that the app started.
unit=codevisor-server.service

# Says "systemctl --user" for everybody who has our unit. A person's own unit of the same name isn't ours.
each_person() {
    for folder in /run/user/*; do
        [ -S "$folder/systemd/private" ] || continue
        person=$(stat -c %U "$folder") || continue
        as_person() { runuser -u "$person" -- env XDG_RUNTIME_DIR="$folder" systemctl --user "$@" 2>/dev/null; }
        case "$(as_person show -p FragmentPath "$unit")" in
        */usr/lib/systemd/user/* | */lib/systemd/user/*) "$@" ;;
        esac
    done
}

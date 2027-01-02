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

# Deletes the newer versions that the app took, about 800 MB each, and a download that waits. They are programs, and stay
# nobody's without the package. All else in the folder is the person's: the data, and a server of install.sh. Homes are
# the persons' own, so root deletes nothing there, and a home from the network can be that of another computer too.
forget_versions() {
    getent passwd | while IFS=: read -r person _ _ _ _ home _; do
        [ -d "$home/.codevisor/versions" ] || [ -d "$home/.codevisor/fetch" ] || continue
        case "$(stat -f -c %T "$home/.codevisor")" in nfs* | smb* | cifs | afs | ceph | fuse*) continue ;; esac
        runuser -u "$person" -- sh -c '
            cd "$1/.codevisor" || exit
            for version in versions/linux-*; do
                # With what the updater puts beside one, such as linux-7.early.
                build=${version#versions/linux-}
                case "${build%%.*}" in "" | *[!0-9]*) ;; *) rm -rf "$version" ;; esac
            done
            rm -rf fetch linux-build
            rmdir versions' sh "$home" </dev/null >/dev/null 2>&1 || true
    done
}

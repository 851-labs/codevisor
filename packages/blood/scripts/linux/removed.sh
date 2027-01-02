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
stop() { as_person disable --now "$unit"; }
# What the servers and their runners started ends with them.
is_server() {
    case "$(cat "/proc/$1/comm" 2>/dev/null)" in codevisor-serve* | codevisor-runne*) echo "$1" ;; esac
}
end() {
    for process in $(each_program is_server); do kill "-$1" "$process" 2>/dev/null || true; done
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

# An update isn't a removal, and both Debian and rpm call this for it too.
case "${1:-}" in
upgrade | failed-upgrade | 1) ;;
*)
    each_person stop || true
    end TERM
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        if [ -z "$(each_program is_server)" ]; then break; fi
        sleep 1
    done
    end KILL
    # Debian may only set the package aside for a moment.
    if [ "${1:-}" != deconfigure ]; then
        ln -sfn package "$here/app"
        rm -rf "$here/versions"
        forget_versions
    fi
    ;;
esac

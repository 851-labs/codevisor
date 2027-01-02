stop() { as_person disable --now "$unit"; }
# Our servers and their runners on this system, and not those in a container. What they started ends with them. In some
# containers only the person may see which program it is, and not root. Linux cuts the names off.
ours() {
    for process in /proc/[0-9]*; do
        case "$(cat "$process/comm" 2>/dev/null)" in codevisor-serve* | codevisor-runne*) ;; *) continue ;; esac
        person=$(stat -c %U "$process" 2>/dev/null) || continue
        case "$(runuser -u "$person" -- readlink "$process/exe" 2>/dev/null)" in
        /usr/lib/codevisor/app/* | */.codevisor/versions/linux-[0-9]*/*) ;;
        *) continue ;;
        esac
        if [ "$process/root" -ef / ] || ! [ -e "$process/root" ]; then echo "${process#/proc/}"; fi
    done
}
end() {
    for process in $(ours); do kill "-$1" "$process" 2>/dev/null || true; done
}
# An update isn't a removal, and both Debian and rpm call this for it too.
case "${1:-}" in
upgrade | failed-upgrade | 1) ;;
*)
    each_person stop || true
    end TERM
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        if [ -z "$(ours)" ]; then break; fi
        sleep 1
    done
    end KILL
    # Debian may only set the package aside for a moment.
    if [ "${1:-}" != deconfigure ]; then forget_versions; fi
    ;;
esac

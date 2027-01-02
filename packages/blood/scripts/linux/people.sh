# What the package does with the servers that it runs for people. package.mjs puts this in front of installed.sh and
# removed.sh. Each person who opened the app has one: the unit of their own systemd, or a process that the app started.
#
# The files of the package are in `package`. Each version also has a folder of its own in `versions`, with hard links to
# them, and `app` is a link to the one that starts. So an older version that still runs keeps all its files when the
# package manager replaces those in `package`, and it takes no room until then.
here=/usr/lib/codevisor

# Our programs on this system, and not those in a container. In some containers only the person may see which program it
# is, and not root. Linux cuts the names off. Calls "$@" with the process, its person and the folder of its version.
each_program() {
    for process in /proc/[0-9]*; do
        case "$(cat "$process/comm" 2>/dev/null)" in codevisor-*) ;; *) continue ;; esac
        person=$(stat -c %U "$process" 2>/dev/null) || continue
        program=$(runuser -u "$person" -- readlink "$process/exe" 2>/dev/null)
        case "$program" in
        "$here"/*/bin/* | "$here"/*/libexec/* | */.codevisor/versions/linux-[0-9]*/*) ;;
        *) continue ;;
        esac
        if ! [ "$process/root" -ef / ] && [ -e "$process/root" ]; then continue; fi
        folder=${program%/bin/*}
        "$@" "${process#/proc/}" "$person" "${folder%/libexec/*}"
    done
}

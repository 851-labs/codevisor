# Gives this version its folder.
build=$(sed -n 's/.*"buildNumber":\([0-9]*\).*/\1/p' "$here/package/BUILD.json")
give_folder() {
    mkdir -p "$here/versions"
    rm -rf "$here/versions/.next" "$here/versions/.last"
    cp -al "$here/package" "$here/versions/.next" 2>/dev/null || return 1
    if [ -e "$here/versions/$build" ]; then mv "$here/versions/$build" "$here/versions/.last"; fi
    mv "$here/versions/.next" "$here/versions/$build"
    rm -rf "$here/versions/.last"
    ln -sfn "versions/$build" "$here/app"
}
# Without hard links the app runs from the files of the package itself, as `app` of the package says.
if [ -n "$build" ]; then give_folder || rm -rf "$here/versions/.next"; fi

# Asks each running server to change to this version. The command pauses the chats first, or leaves the server as it is
# when that would end somebody's work. Then the new version waits for the next start.
change_server() {
    case "$(cat "/proc/$1/comm")" in codevisor-serve*) ;; *) return ;; esac
    # Its home doesn't have to be the usual one. Asked with another, the command would miss it and start a second one.
    environment=$(runuser -u "$2" -- cat "/proc/$1/environ" 2>/dev/null | tr '\0' '\n')
    home=$(echo "$environment" | sed -n 's/^HOME=//p')
    if [ -z "$home" ]; then home=$(getent passwd "$2" | cut -d: -f6); fi
    data=$(echo "$environment" | sed -n 's/^CODEVISOR_DATA_DIR=//p')
    runtime=/run/user/$(id -u "$2")
    set -- "$2" -- env HOME="$home" ${data:+CODEVISOR_DATA_DIR="$data"}
    if [ -S "$runtime/systemd/private" ]; then
        set -- "$@" XDG_RUNTIME_DIR="$runtime"
        runuser -u "$@" systemctl --user daemon-reload 2>/dev/null || true
    fi
    (cd / && runuser -u "$@" /usr/bin/codevisor restart --when-paused </dev/null >/dev/null) || true
}
# Debian names the version before this one, and rpm counts. Arch says its number, and nothing runs at the first time.
case "${1:-}:${2:-}" in
configure: | 1:) ;;
*) each_program change_server ;;
esac

# An older version stays while something runs from it. The next update takes it away.
folder_of_program() { echo "$3"; }
used=$(each_program folder_of_program)
for version in "$here"/versions/*; do
    if [ "${version##*/}" = "$build" ] || echo "$used" | grep -qxF "$version"; then continue; fi
    rm -rf "$version"
done

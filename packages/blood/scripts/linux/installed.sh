restart() {
    as_person daemon-reload
    as_person try-restart "$unit"
}
# Debian names the version before this one, and rpm counts. Arch only calls this for an update.
case "${1:-}:${2:-}" in
configure: | 1:) ;;
*) each_person restart || true ;;
esac

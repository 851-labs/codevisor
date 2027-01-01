before=""
ends=$((SECONDS + 240))
while ((SECONDS < ends)); do
  now="build $(build), $(state), app $(app_process)"
  if [[ "$now" != "$before" ]]; then
    log "$now"
    before="$now"
  fi
  if [[ -n "${CUT_POWER_AT:-}" && "$(state)" == *"$CUT_POWER_AT"* ]]; then
    freeze_all
    log "cutting the power"
    sudo reboot -q -n
  fi
  case "$(state)" in *healthy* | *restored* | *not_installed* | *restore_failed*) break ;; esac
  sleep "$([[ -n "${CUT_POWER_AT:-}" ]] && echo 0.02 || echo 0.3)"
done

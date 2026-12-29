#!/bin/bash
set -euo pipefail
umask 077
export LC_ALL=C PATH=/usr/local/bin:/usr/bin:/bin

fail() {
  printf 'Linux preview smoke failed: %s\n' "$*" >&2
  exit 1
}

clock_ms() {
  local uptime
  read -r uptime _ </proc/uptime
  now=$((10#${uptime/./} * 10))
}

begin_wait() {
  clock_ms
  deadline=$((now + 1000 * $1))
  waiting_for=$2
}

retry() {
  clock_ms
  (( now < deadline )) || fail "timed out waiting for $waiting_for"
  sleep 0.05
}

child_running() {
  local stat state owner
  [[ -n $pid && -O /proc/$pid ]] || return 1
  IFS= read -r stat 2>/dev/null <"/proc/$pid/stat" || return 1
  read -r state owner _ <<<"${stat##*) }"
  [[ $owner == "$$" && $state != Z && $state != X ]]
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM HUP
  set +e
  if (( dragging )); then (run xdotool mouseup 1) || status=1; fi
  if child_running; then
    kill -TERM "$pid"
    clock_ms
    local limit=$((now + 2000))
    while child_running && (( now < limit )); do sleep 0.05; clock_ms; done
    if child_running; then kill -KILL "$pid"; fi
  fi
  if [[ -n $pid ]]; then wait "$pid"; fi
  for log in "$work/preview.log" "$work/tools.log"; do
    if [[ -s $log ]]; then cat "$log" >&2; status=1; fi
  done
  cd /
  rm -rf -- "$work" || status=1
  exit "$status"
}

run() {
  local status=0
  timeout --foreground --kill-after=1s 8s "${private[@]}" "$@" 2>>tools.log || status=$?
  [[ ! -s tools.log ]] || fail "$1 reported diagnostics"
  if [[ $1 == xdotool && $2 == search && $status == 1 ]]; then return 0; fi
  (( status == 0 )) || fail "$1 $2 exited with status $status"
}

require_preview() {
  child_running || fail "preview exited before Alt+F4"
  [[ ! -s preview.log ]] || fail "preview reported diagnostics"
}

require_owner() {
  local owner name
  require_preview
  [[ /proc/$pid/exe -ef $binary ]] || fail "preview executable changed"
  owner=$(run xdotool getwindowpid "$window")
  [[ $owner == "$pid" ]] || fail "window owner changed"
  name=$(run xdotool getwindowname "$window")
  [[ $name == "$title" ]] || fail "window title changed"
}

read_geometry() {
  local info
  require_owner
  info=$(run xwininfo -id "$window" -tree -stats)
  read -r root parent x y width height mapped <<<"$(awk '
    /^ *Root window id:/ { root=$4 }
    /^ *Parent window id:/ { parent=$4 }
    /^ *Absolute upper-left X:/ { x=$4 }
    /^ *Absolute upper-left Y:/ { y=$4 }
    /^ *Width:/ { width=$2 }
    /^ *Height:/ { height=$2 }
    /^ *Map State:/ { mapped=$3 }
    END { print root, parent, x, y, width, height, mapped }
  ' <<<"$info")"
  [[ $root =~ ^0x[[:xdigit:]]+$ && $parent =~ ^0x[[:xdigit:]]+$ ]] || fail "invalid X11 parent"
  [[ $x =~ ^-?[0-9]+$ && $y =~ ^-?[0-9]+$ && $width =~ ^[0-9]+$ && $height =~ ^[0-9]+$ ]] ||
    fail "invalid client geometry"
  if [[ -n $frame ]]; then
    [[ $mapped == IsViewable && $parent == "$frame" ]] || fail "client hidden or reparented"
  fi
}

require_focus() {
  local active focus
  require_owner
  active=$(run xdotool getactivewindow)
  [[ $active == "$window" ]] || fail "preview lost activation"
  focus=$(run xdotool getwindowfocus -f)
  [[ $focus == "$window" ]] || fail "preview lost keyboard focus"
}

find_frame() {
  local extents pattern
  begin_wait 60 "the preview window"
  while :; do
    require_preview
    window=$(run xdotool search --onlyvisible --all --pid "$pid" --name "^$title$")
    [[ -z $window ]] || break
    retry
  done
  [[ $window =~ ^[1-9][0-9]*$ ]] || fail "expected exactly one preview window"

  begin_wait 10 "Openbox decorations"
  pattern='^_NET_FRAME_EXTENTS\(CARDINAL\) = ([0-9]+), ([0-9]+), ([0-9]+), ([0-9]+)$'
  while :; do
    read_geometry
    extents=$(run xprop -id "$window" _NET_FRAME_EXTENTS)
    if [[ $mapped == IsViewable && $extents =~ $pattern ]]; then
      left=${BASH_REMATCH[1]}
      right=${BASH_REMATCH[2]}
      top=${BASH_REMATCH[3]}
      bottom=${BASH_REMATCH[4]}
      if (( top > 0 && parent != 0 && parent != root && parent != window )); then
        frame=$parent
        break
      fi
    fi
    retry
  done
  require_owner
  run xdotool windowactivate --sync "$window"
  require_focus
}

drag_distance() {
  if (( $2 >= 60 )); then echo 48
  elif (( $1 >= 60 )); then echo -48
  else echo 0
  fi
}

drag_frame() {
  local screen screen_w screen_h dx dy start_x start_y pointer
  read_geometry
  screen=$(run xdotool getdisplaygeometry)
  read -r screen_w screen_h <<<"$screen"
  start_x=$x
  start_y=$y
  dx=$(drag_distance "$((x - left))" "$((screen_w - x - width - right))")
  dy=$(drag_distance "$((y - top))" "$((screen_h - y - height - bottom))")
  (( dx || dy )) || fail "display has no room to drag the frame"
  require_focus
  run xdotool mousemove --window "$frame" "$((left + width / 2))" "$((top / 2))"
  pointer=$(run xdotool getmouselocation --shell)
  [[ $pointer =~ WINDOW=($window|$((frame)))$ ]] || fail "pointer missed the preview frame"
  require_focus
  dragging=1
  run xdotool mousedown 1
  run xdotool mousemove_relative -- "$((dx / 4))" "$((dy / 4))"
  require_owner
  run xdotool mousemove_relative -- "$((3 * dx / 4))" "$((3 * dy / 4))"
  run xdotool mouseup 1
  dragging=0
  begin_wait 5 "native title bar movement"
  while :; do
    read_geometry
    if (( (x - start_x) * dx >= dx * dx / 2 && (y - start_y) * dy >= dy * dy / 2 )); then break; fi
    retry
  done
  require_focus
}

changed_pixels() {
  run "$convert" initial.png sample.png +repage -crop "$1" +repage \
    -compose Difference -composite -colorspace Gray -threshold 10% -format '%[fx:round(mean*w*h)]' info:
}

capture() {
  local stage=$1 previous='' size body controls stats colors signature changed sampled_at
  local expected_width=$width expected_height=$height
  begin_wait 30 "a rendered $stage frame"
  while :; do
    read_geometry
    require_focus
    clock_ms
    sampled_at=$now
    run import -window "$frame" -silent png24:- >sample.png
    read_geometry
    (( width == expected_width && height == expected_height )) || fail "client resized during $stage capture"
    size=$(run "$convert" sample.png -format '%wx%h' info:)
    [[ $size == "$((width + left + right))x$((height + top + bottom))" ]] ||
      fail "unexpected frame size $size"
    body="$((width - width / 3))x$((height - 170))+$((left + width / 3))+$((top + 54))"
    controls="$((width / 2))x48+$((left + width / 2))+$((top + height - 56))"
    stats=$(run "$convert" sample.png +repage -crop "$body" +repage -format '%k %#' info:)
    read -r colors signature <<<"$stats"
    if (( colors < 24 )) || [[ -z $signature || $signature != "$previous" ]]; then
      previous=$signature
      retry
      continue
    fi
    if [[ $stage == draft || $stage == tests ]]; then
      changed=$(changed_pixels "$controls")
      if [[ $stage == draft ]]; then
        (( changed >= 150 )) || { retry; continue; }
      else
        (( sampled_at >= earliest_reply && changed < 50 )) || { retry; continue; }
        changed=$(changed_pixels "$body")
        (( changed >= 500 )) || { retry; continue; }
      fi
    fi
    mv sample.png "$stage.png"
    break
  done
}

send_tests() {
  local delivery_ms=650 response_ms=800 earliest_reply
  require_focus
  run xdotool type tests
  capture draft
  require_focus
  run xdotool key Return
  clock_ms
  earliest_reply=$((now + delivery_ms + response_ms))
  capture tests
}

click_header() {
  local column=$1 state=$2 value
  require_focus
  run xdotool mousemove --window "$window" "$column" 26 click 1 mousemove --window "$window" 270 60
  begin_wait 10 "the $state header"
  while :; do
    require_focus
    run import -window "$window" -silent png24:- >header.png
    if [[ $state == collapsed ]]; then
      value=$(run "$convert" header.png -format '%[fx:round(255*p{5,180}.g)]' info:)
      (( value > 250 )) && break
    else
      value=$(run "$convert" header.png -format '%[fx:round(255*(p{36,16}.g-p{92,16}.g))]' info:)
      if [[ $state == Bots ]]; then (( value < -12 )) && break
      else (( value > 12 )) && break; fi
    fi
    retry
  done
}

resize_preview() {
  require_focus
  run xdotool windowsize "$window" 500 540
  begin_wait 8 "a 500x540 client"
  while :; do
    read_geometry
    (( width == 500 && height == 540 )) && break
    retry
  done
  capture compact
}

close_preview() {
  local status=0
  require_focus
  run xdotool key alt+F4
  begin_wait 10 "clean exit after Alt+F4"
  while child_running; do retry; done
  wait "$pid" || status=$?
  pid=''
  (( status == 0 )) || fail "preview exited with status $status"
  [[ ! -s preview.log ]] || fail "preview reported diagnostics"
}

[[ $# == 2 && $1 == /* && -f $1 && -x $1 && ! -L $1 ]] || fail "expected an absolute preview executable and output directory"
[[ $2 == /* && -d $2 && -O $2 && ! -L $2 ]] || fail "expected a private output directory"
[[ ${DISPLAY:-} =~ ^:[0-9]+(\.[0-9]+)?$ ]] || fail "expected a dedicated local X display"
binary=$1
output=$2
title='Codevisor Blood Preview'
pid=''
frame=''
dragging=0
work=$(mktemp -d "$output/.linux-window.XXXXXXXX")
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
cd "$work"
mkdir home cache config data state runtime tmp
private=(env -i PATH="$PATH" DISPLAY="$DISPLAY" XAUTHORITY="${XAUTHORITY:?}" LC_ALL=C
  HOME="$work/home" TMPDIR="$work/tmp" XDG_RUNTIME_DIR="$work/runtime" XDG_CACHE_HOME="$work/cache"
  XDG_CONFIG_HOME="$work/config" XDG_DATA_HOME="$work/data" XDG_STATE_HOME="$work/state")
renderer=()
for key in LD_LIBRARY_PATH VK_ICD_FILENAMES VK_DRIVER_FILES WGPU_BACKEND WGPU_ADAPTER_NAME \
  LIBGL_ALWAYS_SOFTWARE MESA_LOADER_DRIVER_OVERRIDE GALLIUM_DRIVER LP_NUM_THREADS; do
  if [[ -v $key ]]; then renderer+=("$key=${!key}"); fi
done
convert=convert
if command -v magick >/dev/null; then convert=magick; fi
"${private[@]}" "${renderer[@]}" LC_ALL=C.UTF-8 "$binary" </dev/null >preview.log 2>&1 &
pid=$!
find_frame
drag_frame
capture initial
send_tests
click_header 244 collapsed
click_header 26 Code
click_header 36 Bots
click_header 92 Code
resize_preview
close_preview
set -C
cat initial.png >"$output/linux-window.png"
cat draft.png >"$output/linux-draft.png"
cat tests.png >"$output/linux-tests.png"
cat compact.png >"$output/linux-compact.png"

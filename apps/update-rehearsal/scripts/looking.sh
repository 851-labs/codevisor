log() { echo "$(date +%T) $*" | tee -a "$results/timeline.log"; }
build() { plutil -extract CFBundleVersion raw "$app/Contents/Info.plist" 2>/dev/null || echo none; }
state() { jq -c .state "$home_update/update.json" 2>/dev/null || echo none; }
app_process() { pgrep -f "^$app/Contents/MacOS/Codevisor" | head -1 || true; }
freeze_all() {
  for process in $(pgrep -f "^($app|$home_update)/" || true); do kill -STOP "$process" 2>/dev/null || true; done
}

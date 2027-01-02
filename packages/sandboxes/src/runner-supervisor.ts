import { environmentAssignments, sandboxMark, shellQuote } from "./bootstrap.js"

const retrySeconds = 5

const supervise = [
  'runner="$1"; data="$2"',
  'while test -f "$data/runner.json"; do',
  "  (",
  "    set -e",
  "    flock -n 8 || exit 0",
  "    flock -n 9 || exit 0",
  '    if test -d "$runner.pending"; then',
  '      echo "Restoring the previous runner after an interrupted update"',
  '      rm -rf "$runner"',
  '      mv "$runner.pending" "$runner"',
  '    elif ! test -d "$runner" && test -d "$runner.previous"; then',
  '      mv "$runner.previous" "$runner"',
  "    fi",
  "    exec 8>&-",
  '    exec "$runner/bin/codevisor-runner" --data-dir "$data"',
  '  ) 8>>"$data/update.lock" 9>>"$data/runner.lock"',
  `  if test -f "$data/runner.json"; then sleep ${retrySeconds}; fi`,
  "done"
].join("\n")

export const superviseRunner = (env?: Readonly<Record<string, string>>) => [
  `as_runner ${environmentAssignments({ ...sandboxMark, ...env })}sh -ec ${shellQuote(
    [
      "umask 077",
      'test -f "$2/runner.json"',
      'if ! flock -n "$2/update.lock" true; then echo updating',
      'elif flock -n "$2/runner.lock" true; then echo stopped',
      "else echo running; fi",
      `nohup flock -n -o "$2/supervisor.lock" sh -c ${shellQuote(supervise)} sh "$1" "$2" </dev/null >>"$2/runner.log" 2>&1 &`
    ].join("\n")
  )} sh "$runner" "$data"`
]

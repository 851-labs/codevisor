import { environmentAssignments, serverUserLines, shellQuote } from "./bootstrap.js"
import type { ExecRequest } from "./provider.js"

const runnerHome = [
  ...serverUserLines,
  'test -n "$home"',
  'cd "$home"',
  'runner="$home/.codevisor/runner"',
  'data="$home/.codevisor/runner-data"',
  'as_runner() { as_server env PATH="$home/.local/bin:$PATH" "$@"; }'
]

const startLines = (env?: Readonly<Record<string, string>>) => [
  `as_runner ${environmentAssignments(env)}sh -ec '`,
  "  umask 077",
  '  test -f "$2/runner.json"',
  '  nohup flock -n -F "$2/runner.lock" "$1/bin/codevisor-runner" --data-dir "$2" </dev/null >>"$2/runner.log" 2>&1 &',
  `' sh "$runner" "$data"`
]

export const startRunnerRequest = (env?: Readonly<Record<string, string>>): ExecRequest => ({
  script: ["set -eu", ...runnerHome, ...startLines(env), ""].join("\n")
})

export const runnerWorkRequest = (request: unknown): ExecRequest => ({
  script: [
    "set -eu",
    ...runnerHome,
    'as_runner "$runner/bin/codevisor-runner" --data-dir "$data" --saved-work',
    ""
  ].join("\n"),
  stdin: JSON.stringify(request),
  timeoutMs: 5 * 60_000
})

const install = [
  "set -eu",
  "umask 077",
  'base="$1"; runner="$2"; data="$3"',
  'mkdir -p "$runner" "$data"',
  'case "$(uname -m)" in',
  "  x86_64) arch=x64 ;;",
  "  aarch64|arm64) arch=arm64 ;;",
  '  *) echo "Unsupported runner architecture" >&2; exit 1 ;;',
  "esac",
  "temp=$(mktemp -d)",
  `trap 'rm -rf "$temp"' EXIT`,
  "download() {",
  '  name="codevisor-runner$1-linux-$arch.tar.gz"',
  '  curl --retry 2 -fsSL "$base/$name" -o "$temp/$name"',
  '  checksum=$(curl --retry 2 -fsSL "$base/$name.sha256")',
  '  test "${#checksum}" = 64',
  '  test "$(sha256sum "$temp/$name" | cut -d" " -f1)" = "$checksum"',
  "}",
  'download "" & core=$!',
  'download "-net" & net=$!',
  'download "-media" & media=$!',
  'node_pid=""',
  `if ! node -e 'process.exit(process.versions.node.split(".")[0] === "24" ? 0 : 1)' 2>/dev/null; then`,
  '  download "-node" & node_pid=$!',
  "fi",
  'codex_pid=""',
  'if [ "$4" = "codex" ] && ! command -v codex >/dev/null; then',
  '  (curl --retry 2 -fsSL https://chatgpt.com/codex/install.sh -o "$temp/install-codex" && sh "$temp/install-codex") & codex_pid=$!',
  "fi",
  "failed=0",
  'for pid in "$core" "$net" "$media" "$node_pid" "$codex_pid"; do',
  '  if [ -n "$pid" ]; then wait "$pid" || failed=1; fi',
  "done",
  'test "$failed" = 0',
  'for archive in "$temp"/*.tar.gz; do tar -xzf "$archive" -C "$runner"; done',
  'if [ "$4" = "codex" ]; then codex --version; fi'
].join("\n")

export const installRunnerRequest = (
  archiveBase: string,
  harness: "codex" | "claude-code" = "codex"
): ExecRequest => ({
  timeoutMs: 10 * 60_000,
  script: [
    "set -eu",
    'if [ "$(id -u)" = 0 ] && ! id codevisor >/dev/null 2>&1; then useradd -m -s /bin/bash codevisor; fi',
    ...runnerHome,
    `as_runner sh -ec ${shellQuote(install)} sh ${shellQuote(archiveBase.replace(/\/+$/, ""))} "$runner" "$data" ${shellQuote(harness)} </dev/null`,
    ""
  ].join("\n")
})

const checkoutPushedBranch = (branches: ReadonlyArray<string>) => [
  'repo="$home/.codevisor/project"',
  "for branch in " + branches.map(shellQuote).join(" ") + "; do",
  '  as_runner git check-ref-format --branch "$branch" >/dev/null || exit 1',
  '  remote="refs/remotes/origin/$branch"',
  '  if as_runner git -C "$repo" show-ref --verify --quiet "$remote"; then',
  '    as_runner git -C "$repo" checkout -q -B "$branch" --track "$remote"',
  "    break",
  "  fi",
  "done"
]

export const joinRunnerRequest = (
  inviteCode: string,
  sandboxId: string,
  name: string,
  env?: Readonly<Record<string, string>>,
  branches: ReadonlyArray<string> = []
): ExecRequest => ({
  timeoutMs: 10 * 60_000,
  stdin: JSON.stringify({ inviteCode, sandboxId, name }),
  script: [
    "set -eu",
    ...runnerHome,
    `as_runner ${environmentAssignments(env)}"$runner/bin/codevisor-runner" --data-dir "$data" --provision`,
    ...(branches.length ? checkoutPushedBranch(branches) : []),
    ...startLines(env),
    ""
  ].join("\n")
})

const stageUpdate = [
  "set -eu",
  "umask 077",
  'base="$1"; runner="$2"; data="$3"; device="$4"; idle="$5"; version="$6"',
  'test -f "$data/runner.json"',
  'stage=$(mktemp -d "$runner.next.XXXXXXXX")',
  `trap 'rm -rf "$stage"' EXIT`,
  `sh -ec ${shellQuote(install)} sh "$base" "$stage" "$data" "$7"`,
  'test "$(cat "$stage/RUNNER_PROTOCOL")" = 1',
  'test "$(cat "$stage/RUNNER_UPDATE")" = 1',
  '"$stage/bin/codevisor-runner" --data-dir "$data" --activate-update "$stage" "$device" "$idle" "$version"'
].join("\n")

export const updateRunnerRequest = (
  release: {
    archiveBase: string
    version: string
    harnessId?: "codex" | "claude-code" | undefined
  },
  deviceId: string,
  idle: boolean,
  env?: Readonly<Record<string, string>>
): ExecRequest => ({
  timeoutMs: 10 * 60_000,
  script: [
    "set -eu",
    ...runnerHome,
    `as_runner ${environmentAssignments(env)}flock -n -E 75 -o "$data/update.lock" sh -ec ${shellQuote(stageUpdate)} sh ${shellQuote(release.archiveBase)} "$runner" "$data" ${shellQuote(deviceId)} ${idle ? "idle" : "active"} ${shellQuote(release.version)} ${shellQuote(release.harnessId ?? "codex")} </dev/null`,
    ""
  ].join("\n")
})

import { SANDBOX_SERVER_PORT, shellQuote } from "./bootstrap.js"
import type { ExecRequest, ExecResult } from "./provider.js"

export type DetachedState =
  | { readonly state: "running" }
  | { readonly state: "ended"; readonly result: ExecResult }

const lookTimeoutMs = 60 * 1000
const halfSecondsToAnswer = 6
const stillRunning = "running"
const lost = "lost"

export const beginDetached = (
  name: string,
  request: { readonly method: string; readonly path: string; readonly body: unknown },
  port = SANDBOX_SERVER_PORT
): ExecRequest => {
  const url = shellQuote(`http://127.0.0.1:${port}${request.path}`)
  const send = `curl -sS --fail-with-body -X ${shellQuote(request.method)} -H "content-type: application/json" --data-binary @"$0/body" ${url}`
  const run = `${send} >"$0/reply" 2>"$0/problem" </dev/null; echo $? >"$0/part"; mv "$0/part" "$0/exit"`
  return {
    script: `${folderOf(name)}
if mkdir -m 700 "$folder" 2>/dev/null; then
  cat >"$folder/body"
  detach="$(command -v setsid || true)"
  nohup $detach sh -c ${shellQuote(run)} "$folder" >/dev/null 2>&1 </dev/null &
  echo $! >"$folder/pid"
fi
for turn in $(seq ${halfSecondsToAnswer}); do [ -f "$folder/exit" ] && break; sleep 0.5; done
${show}`,
    stdin: JSON.stringify(request.body ?? {}),
    timeoutMs: lookTimeoutMs
  }
}

export const lookAtDetached = (name: string): ExecRequest => ({
  script: `${folderOf(name)}\n${show}`,
  timeoutMs: lookTimeoutMs
})

export const detachedState = (looked: ExecResult): DetachedState => {
  if (looked.exitCode !== 0) return { state: "ended", result: looked }
  const end = looked.stdout.indexOf("\n")
  const first = looked.stdout.slice(0, end === -1 ? undefined : end).trim()
  if (first === stillRunning) return { state: "running" }
  if (first === lost) {
    const stderr = "The sandbox stopped while it was working on this. Try again."
    return { state: "ended", result: { exitCode: 1, stdout: "", stderr } }
  }
  const stdout = looked.stdout.slice(end + 1)
  return { state: "ended", result: { exitCode: Number(first), stdout, stderr: looked.stderr } }
}

const folderOf = (name: string): string =>
  `umask 077; folder="\${TMPDIR:-/tmp}/codevisor-request-"${shellQuote(name)}`

const show = `show_end() { cat "$folder/exit" "$folder/reply"; cat "$folder/problem" >&2; }
if [ -f "$folder/exit" ]; then show_end
elif kill -0 "$(cat "$folder/pid" 2>/dev/null)" 2>/dev/null; then echo ${stillRunning}
elif [ -f "$folder/exit" ]; then show_end
else echo ${lost}; fi`

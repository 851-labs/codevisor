import { Buffer } from "node:buffer"
import { randomUUID } from "node:crypto"

import type { ExecRequest, ExecResult } from "./provider.js"
import { RunpodError, type RunpodApi } from "./runpod-api.js"

const envChunk = 16 * 1024
const uploadSize = 4 * envChunk
const pageSize = 512 * 1024
const defaultTimeoutMs = 10 * 60 * 1000

type Run = (script: string, env?: Record<string, string>) => ReturnType<RunpodApi["command"]>

export const runpodExec = async (
  api: RunpodApi,
  id: string,
  request: ExecRequest
): Promise<ExecResult> => {
  const dir = "/tmp/codevisor-" + randomUUID()
  const deadline = Date.now() + (request.timeoutMs ?? defaultTimeoutMs)
  const run: Run = (script, env) => api.command(id, ["sh", "-ec", script], env)
  const enter = `cd '${dir}'`
  try {
    const staged = await stage(run, dir, request, deadline)
    if (Date.now() >= deadline) return timedOut()
    const seconds = Math.ceil((deadline - Date.now()) / 1000)
    const start = [...staged.setup, launch(seconds), collect(0)].join("\n")
    const read = (page: number, initial?: () => Promise<Reply>) =>
      collectReply(() => run(enter + "; " + collect(page)), deadline, initial)
    const first = await read(0, () => run(start, staged.env))
    return await output(first, read, deadline)
  } finally {
    await run(`rm -rf -- '${dir}'`).catch(() => undefined)
  }
}

const collectionRetries = 3

const collectReply = async (
  resume: () => Promise<Reply>,
  deadline: number,
  first = resume
): Promise<Reply> => {
  let request = first
  for (let attempt = 0; ; attempt++) {
    try {
      return await request()
    } catch (cause) {
      if (attempt >= collectionRetries || Date.now() >= deadline) throw cause
      if (cause instanceof RunpodError && cause.status !== undefined && cause.status < 500)
        throw cause
      request = resume
    }
  }
}

const stage = async (run: Run, dir: string, request: ExecRequest, deadline: number) => {
  const setup = [`mkdir -m 700 '${dir}'; cd '${dir}'`]
  const env: Record<string, string> = {}
  const files = { script: request.script, input: request.stdin ?? "" }
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text).toString("base64")
    let offset = 0
    while (data.length - offset > uploadSize) {
      if (Date.now() >= deadline) throw new RunpodError("Runpod timed out sending the command.")
      const batch: Record<string, string> = {}
      const decode = payload(name, data.slice(offset, offset + uploadSize), batch)
      await run(`${setup[0]}; ${decode}`, batch)
      setup[0] = `cd '${dir}'`
      offset += uploadSize
    }
    setup.push(payload(name, data.slice(offset), env))
  }
  return { setup, env }
}

const payload = (name: string, content: string, env: Record<string, string>) => {
  const keys: string[] = []
  for (let i = 0; i < content.length; i += envChunk) {
    const key = `CV_${name}_${i}`
    keys.push(key)
    env[key] = content.slice(i, i + envChunk)
  }
  if (!keys.length) return `: > ${name}`
  const values = keys.map((key) => `"$${key}"`).join(" ")
  return `printf '%s' ${values} | base64 -d >> ${name}; unset ${keys.join(" ")}`
}

type Reply = Pick<ExecResult, "stdout" | "stderr">

const output = async (
  first: Reply,
  read: (page: number) => Promise<Reply>,
  deadline: number
): Promise<ExecResult> => {
  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  let response = first
  while (true) {
    if (response.stdout !== "") {
      const match = /^(\d+) (\d+)\n(.*)$/.exec(response.stdout)
      if (!match) throw new RunpodError("Invalid Runpod command result.")
      stdout.push(Buffer.from(match[3] ?? "", "base64"))
      stderr.push(Buffer.from(response.stderr, "base64"))
      if (stdout.length * pageSize >= Number(match[2])) {
        return {
          exitCode: Number(match[1]),
          stdout: Buffer.concat(stdout).toString(),
          stderr: Buffer.concat(stderr).toString()
        }
      }
    }
    if (Date.now() >= deadline) return timedOut()
    response = await read(stdout.length)
  }
}

const timedOut = () => ({ exitCode: 124, stdout: "", stderr: "Runpod command timed out." })

const launch = (seconds: number) => `nohup sh -c '
dir="$PWD"
cd /workspace && timeout -k 5s ${seconds}s sh "$dir/script" <"$dir/input" >"$dir/out" 2>"$dir/err"
echo $? >"$dir/code.tmp"
mv "$dir/code.tmp" "$dir/code"
' </dev/null >/dev/null 2>&1 &`

const collect = (page: number) => `
for delay in 0.05 0.1 0.25 0.5 1 2 4 8; do
  [ ! -f code ] || break
  sleep "$delay"
done
[ -f code ] || exit 0
size=$(stat -c %s out err | sort -rn | head -1)
printf '%s %s\\n' "$(cat code)" "$size"
dd if=out bs=${pageSize} skip=${page} count=1 status=none | base64 -w0
dd if=err bs=${pageSize} skip=${page} count=1 status=none | base64 -w0 >&2`

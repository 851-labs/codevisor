import { execFile } from "node:child_process"
import { homedir } from "node:os"
import { promisify } from "node:util"

import type { AgentRuntimeService } from "@codevisor/agent-runtime"
import { HttpFailure } from "@codevisor/machine-routes"
import { Effect } from "effect"

const install = async (command: string) => {
  await promisify(execFile)("bash", ["-o", "pipefail", "-c", command], {
    cwd: homedir(),
    timeout: 180_000
  })
}

type Runtime = Pick<AgentRuntimeService, "catalog" | "discoverHarnesses" | "refreshEnvironment">

const ready = async (runtime: Runtime) =>
  (await Effect.runPromise(runtime.discoverHarnesses)).some(
    (harness) => harness.id === "claude-code" && harness.readiness.state === "ready"
  )

const prepare = async (runtime: Runtime, run: typeof install) => {
  if (await ready(runtime)) return
  const definition = runtime.catalog.find((item) => item.id === "claude-code")
  const method = definition?.installMethods?.find((item) => item.kind === "curl")
  if (!method?.command) throw new HttpFailure(422, "Claude Code isn't available on this runner.")
  await run(method.command)
  await Effect.runPromise(runtime.refreshEnvironment)
  if (!(await ready(runtime))) throw new Error("Claude Code isn't on PATH")
}

export const claudeInstaller = (runtime: Runtime, run = install) => {
  let pending: Promise<void> | undefined
  return () => {
    pending ??= prepare(runtime, run).catch(() => {
      pending = undefined
      throw new HttpFailure(
        503,
        "Couldn't install Claude Code in this sandbox. Check its network connection and try again."
      )
    })
    return pending
  }
}

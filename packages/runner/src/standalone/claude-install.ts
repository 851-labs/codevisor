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

type Harness = "claude-code" | "codex"

const ready = async (runtime: Runtime, id: Harness) =>
  (await Effect.runPromise(runtime.discoverHarnesses)).some(
    (harness) => harness.id === id && harness.readiness.state === "ready"
  )

const prepare = async (runtime: Runtime, run: typeof install, id: Harness) => {
  if (await ready(runtime, id)) return
  const definition = runtime.catalog.find((item) => item.id === id)
  const method = definition?.installMethods?.find((item) => item.kind === "curl")
  if (!method?.command) throw new HttpFailure(422, "Harness isn't available on this runner.")
  await run(method.command)
  await Effect.runPromise(runtime.refreshEnvironment)
  if (!(await ready(runtime, id))) throw new Error("Harness isn't on PATH")
}

export const claudeInstaller = (runtime: Runtime, run = install) =>
  harnessInstaller(runtime, "claude-code", run)
export const codexInstaller = (runtime: Runtime, run = install) =>
  harnessInstaller(runtime, "codex", run)

const harnessInstaller = (runtime: Runtime, id: Harness, run: typeof install) => {
  const name = id === "codex" ? "Codex" : "Claude Code"
  let pending: Promise<void> | undefined
  return () => {
    pending ??= prepare(runtime, run, id).catch(() => {
      pending = undefined
      throw new HttpFailure(
        503,
        `Couldn't install ${name} in this sandbox. Check its network connection and try again.`
      )
    })
    return pending
  }
}

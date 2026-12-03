import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  CodeExecutionToolError,
  makeCodeExecutor,
  type CodeToolCall
} from "@codevisor/automation/code-execution"
import type { CallToolResult } from "@modelcontextprotocol/server"
import { afterEach, describe, expect, it } from "vitest"

import { makeExecuteTool, runningJobFields, type ExecuteSession } from "./gateway-execute-core.js"
import type { ExecutionTimers } from "./mcp-gateway-execution.js"
import { makeExecutionJobs } from "./mcp-gateway-jobs.js"

const CLOUD = { id: "codevisor-cloud", name: "Codevisor Cloud" }

const dataDirs: Array<string> = []

afterEach(() => {
  for (const dir of dataDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const manualTimers = () => {
  const pending = new Map<number, () => void>()
  const timers: ExecutionTimers = {
    now: () => 0,
    setTimeout: (callback, ms) => {
      pending.set(ms, callback)
      return () => pending.delete(ms)
    }
  }
  const fire = (ms: number) => {
    const callback = pending.get(ms)
    if (callback === undefined) throw new Error(`No pending ${ms}ms timer`)
    pending.delete(ms)
    callback()
  }
  return { timers, fire }
}

const host = (route: (call: CodeToolCall) => Promise<unknown>) => {
  const dataDir = mkdtempSync(join(tmpdir(), "codevisor-core-"))
  dataDirs.push(dataDir)
  const clock = manualTimers()
  const jobs = makeExecutionJobs({ dataDir, timers: clock.timers })
  const calls: Array<CodeToolCall> = []
  const finished: Array<string | undefined> = []
  const session: ExecuteSession = {
    sessionId: "grant-1",
    stillRunning: (job) => JSON.stringify({ ...runningJobFields(job), next: "poll it" }),
    beginCall: () => ({
      invoker: {
        invoke: (call) => {
          calls.push(call)
          return route(call)
        }
      },
      context: { machine: CLOUD },
      finish: async (error) => {
        finished.push(error)
      },
      failureNote: async () => " (host note)"
    })
  }
  const execute = makeExecuteTool({ codeExecutor: makeCodeExecutor(), jobs })(session)
  const signal = new AbortController().signal
  const run = (code: string, timeoutMs?: number) =>
    execute(
      { code, description: "Test", ...(timeoutMs === undefined ? {} : { timeout_ms: timeoutMs }) },
      { mcpReq: { signal } }
    )
  return { run, calls, finished, jobs, clock }
}

const textOf = (result: CallToolResult): string => {
  const block = result.content[0]
  return block?.type === "text" ? block.text : ""
}

describe("the execute core, hosted with no tools of its own", () => {
  it("runs code against the host's router, with the host as the current machine", async () => {
    const studio = { machineId: "m-studio", name: "Studio", online: true }
    const { run, calls } = host(async (call) => {
      if (call.path === "codevisor.machines.list") return { items: [studio] }
      return { issues: 3 }
    })

    const result = await run(
      `async () => ({ current: machines.current.machineId, found: await (await machines.get("studio")).tools.linear.search({ q: "open" }) })`
    )

    expect(JSON.parse(textOf(result))).toEqual({
      result: { current: "codevisor-cloud", found: { issues: 3 } },
      logs: []
    })
    expect(calls.map(({ path, target }) => ({ path, target }))).toEqual([
      { path: "codevisor.machines.list", target: { internal: true } },
      { path: "linear.search", target: { machine: "m-studio", machineName: "Studio" } }
    ])
  })

  it("hands back the host's job handle when the code outlives its timeout", async () => {
    const release = Promise.withResolvers<unknown>()
    const called = Promise.withResolvers<void>()
    const { run, finished, jobs, clock } = host(() => {
      called.resolve()
      return release.promise
    })

    const pending = run(`async () => machines.current.tools.slow.work()`, 1_000)
    await called.promise
    clock.fire(1_000)
    const handle = JSON.parse(textOf(await pending))

    expect(handle).toMatchObject({ status: "running", running: ["slow.work"], next: "poll it" })
    expect(finished).toEqual([undefined])

    release.resolve("done")
    const waited = await jobs.wait(handle.jobId, 5_000)
    expect(waited?.job).toMatchObject({ state: "completed", result: "done" })
  })

  it("reports a failure with the host's note", async () => {
    const { run, finished } = host(() =>
      Promise.reject(new CodeExecutionToolError("Studio is offline"))
    )

    const result = await run(`async () => machines.current.tools.slow.work()`)

    expect(result.isError).toBe(true)
    expect(textOf(result)).toBe("Studio is offline (host note)")
    expect(finished).toEqual(["Studio is offline"])
  })
})

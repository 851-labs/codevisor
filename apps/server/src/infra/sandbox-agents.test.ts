import { makeFakeSandboxProvider, sandboxRemote, type ExecRequest } from "@codevisor/sandboxes"
import { describe, expect, it } from "vitest"

import { run } from "../server-context.js"
import { makeServices } from "../test-support.js"
import { pushRemainingAgents } from "./sandbox-agents.js"
import { pushOneWaySync } from "./sandbox-sync.js"

const stamp = (wallMs: number) => ({ wallMs, counter: 0, deviceId: "owner" })

const remoteAnswering = (
  answers: ReadonlyArray<{ readonly exitCode: number; readonly stdout: string }>
) => {
  const requests: ExecRequest[] = []
  let harnessReads = 0
  const provider = makeFakeSandboxProvider({
    onExec: (_id, request) => {
      requests.push(request)
      if (!request.script.includes("/v1/harnesses'"))
        return { exitCode: 0, stdout: "{}", stderr: "" }
      const answer = answers[Math.min(harnessReads, answers.length - 1)] ?? {
        exitCode: 0,
        stdout: "[]"
      }
      harnessReads += 1
      return { ...answer, stderr: answer.exitCode === 0 ? "" : "not yet" }
    }
  })
  return {
    requests,
    remote: sandboxRemote(provider, { providerMachineId: "fake-1", platform: "linux" })
  }
}

const ready = JSON.stringify([{ id: "codex", readiness: { state: "ready" } }])
const installing = JSON.stringify([{ id: "codex", readiness: { state: "unavailable" } }])
const bothReady = JSON.stringify([
  { id: "codex", readiness: { state: "ready" } },
  { id: "gemini", readiness: { state: "ready" } }
])

const othersReady = JSON.stringify([
  { id: "opencode", readiness: { state: "ready" } },
  { id: "gemini", readiness: { state: "ready" } }
])

const keysIn = (body: string | undefined): ReadonlyArray<string> =>
  [...(body ?? "").matchAll(/"key":"([^"]+)"/g)].map((match) => match[1] ?? "")

const seeded = async () => {
  const { services } = await makeServices("server-owner")
  await run(
    services.db.mergeSyncEntries("harnesses", [
      { key: "codex", value: { installed: true }, timestamp: stamp(1) },
      { key: "gemini", value: { installed: true }, timestamp: stamp(2) }
    ])
  )
  return services
}

describe("installing the remaining agents on a sandbox", () => {
  it("installs them one at a time, each once the agent before it is ready", async () => {
    const services = await seeded()
    await run(
      services.db.mergeSyncEntries("harnesses", [
        { key: "droid", value: { installed: false }, timestamp: stamp(3) }
      ])
    )
    const { requests, remote } = remoteAnswering([
      { exitCode: 7, stdout: "" },
      { exitCode: 0, stdout: installing },
      { exitCode: 0, stdout: ready },
      { exitCode: 0, stdout: ready },
      { exitCode: 0, stdout: bothReady }
    ])
    const sleeps: number[] = []

    await pushRemainingAgents(
      { db: services.db },
      remote,
      { first: "codex", chosen: () => "codex" },
      {
        attempts: 10,
        intervalMs: 50,
        sleep: (ms) => {
          sleeps.push(ms)
          return Promise.resolve()
        }
      }
    )

    const pushes = requests.filter((request) => request.script.includes("/v1/sync/harnesses'"))
    expect(sleeps).toEqual([50, 50, 50])
    expect(pushes.map((push) => keysIn(push.stdin))).toEqual([
      ["codex", "droid"],
      ["codex", "droid", "gemini"]
    ])
    expect(requests.at(-1)?.script).toContain("/v1/harnesses'")
  })

  it("installs an agent picked after setup began next, without waiting out the one before it", async () => {
    const services = await seeded()
    await run(
      services.db.mergeSyncEntries("harnesses", [
        { key: "opencode", value: { installed: true }, timestamp: stamp(3) }
      ])
    )
    const { requests, remote } = remoteAnswering([
      { exitCode: 0, stdout: installing },
      { exitCode: 0, stdout: othersReady }
    ])
    let chosen = "codex"
    const sleeps: number[] = []

    await pushRemainingAgents(
      { db: services.db },
      remote,
      { first: "codex", chosen: () => chosen },
      {
        attempts: 3,
        intervalMs: 50,
        sleep: (ms) => {
          sleeps.push(ms)
          chosen = "opencode"
          return Promise.resolve()
        }
      }
    )

    const pushes = requests.filter((request) => request.script.includes("/v1/sync/harnesses'"))
    expect(pushes.map((push) => keysIn(push.stdin))).toEqual([
      ["codex", "opencode"],
      ["codex", "opencode", "gemini"]
    ])
    expect(sleeps).toEqual([50])
  })

  it("pushes every agent when the chat's agent has no setting of its own", async () => {
    const services = await seeded()
    const { requests, remote } = remoteAnswering([{ exitCode: 0, stdout: ready }])

    await pushOneWaySync({ db: services.db }, remote, "retired-agent")

    const harnessPut = requests.find((request) => request.script.includes("/v1/sync/harnesses'"))
    expect(harnessPut?.stdin).toContain('"codex"')
    expect(harnessPut?.stdin).toContain('"gemini"')
  })
})

import { AgentRuntimeError } from "@codevisor/agent-runtime"
import { Effect } from "effect"
import { expect, test, vi } from "vitest"

import { override } from "./reading.js"
import { openReports } from "./stand-in-reports.js"
import { PATIENCE, startMachine } from "./tool-machine.js"

const PROBLEM = "The agent crashed at /Users/dana/work/secret.ts after 12 tries"

const startSharing = async (choices: ReadonlyArray<string>) => {
  const reports = await openReports()
  const machine = await startMachine({})
  const timestamp = { wallMs: 1, counter: 0, deviceId: "phone" }
  const entries = choices.map((key) => ({ key, value: true, timestamp }))
  await machine.put("/v1/sync/settings", { entries })
  return { reports, machine }
}

const failPrompts = ({ agents }: Awaited<ReturnType<typeof startMachine>>) => {
  override(agents, {
    prompt: () => Effect.fail(new AgentRuntimeError({ operation: "prompt", message: PROBLEM }))
  })
}

test("reports a failed turn without private details, and counts sub-agents, once both are allowed", async () => {
  const { reports, machine } = await startSharing(["shareCrashReports", "shareAnalytics"])
  const parent = await machine.newChat("Parent")

  await machine.post("/v1/sessions", {
    projectId: "tools-project",
    harnessId: "codex",
    title: "Child",
    createdByAgentId: parent.id
  })
  failPrompts(machine)
  await machine.ask(parent.id, "hello")
  await machine.ask(parent.id, "hello again")

  await vi.waitFor(
    () =>
      expect(reports.map(({ path }) => path).toSorted()).toEqual(["/api/42/envelope/", "/i/v0/e/"]),
    PATIENCE
  )
  const count = reports.find(({ path }) => path === "/i/v0/e/")!.parts[0]
  expect(count).toMatchObject({
    api_key: "stand-in",
    event: "sub agent created",
    distinct_id: expect.stringMatching(/^[a-f\d]{32}$/),
    properties: {
      harness_id: "codex",
      by_bot: false,
      uses_worktree: false,
      platform: "server",
      $geoip_disable: true
    }
  })
  const [head, , event] = reports.find(({ path }) => path === "/api/42/envelope/")!.parts
  expect(event).toMatchObject({
    event_id: head?.["event_id"],
    level: "error",
    tags: {
      component: "turn",
      stop_kind: "harnessFailed",
      harness_id: "codex",
      update_channel: "stable"
    },
    fingerprint: ["turn", "The agent crashed at <path> after # tries"],
    exception: {
      values: [{ type: "HarnessTurnError", value: "The agent crashed at <path> after 12 tries" }]
    }
  })
})

test("sends nothing while neither is allowed", async () => {
  const { reports, machine } = await startSharing([])
  const chat = await machine.newChat("Quiet")

  failPrompts(machine)
  await machine.ask(chat.id, "hello")
  await vi.waitFor(
    async () => expect(JSON.stringify(await machine.items(chat.id))).toContain("The agent crashed"),
    PATIENCE
  )
  await machine.get("/v1/bots")

  expect(reports).toEqual([])
})

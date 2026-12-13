import { createHash } from "node:crypto"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  canonicalExecutionArgs,
  type CodevisorExecutionState,
  type EventEnvelope
} from "@codevisor/api"
import { describe, expect, it } from "vitest"

import { makeEventFanout } from "../server.js"
import { makeServices, run, tempDirs } from "../test-support.js"
import { field } from "./response-test-support.js"
import { sessionEventSink } from "./session-events.js"

const args = { description: "List open Linear issues", code: "async () => tools.linear.list()" }
const argsHash = (input: unknown) =>
  createHash("sha256").update(canonicalExecutionArgs(input)).digest("hex")

const running: CodevisorExecutionState = { state: "running", status: "Listing issues", calls: [] }
const completed: CodevisorExecutionState = {
  state: "completed",
  calls: [{ path: "linear.list_issues", ok: true, ms: 12 }]
}

describe("session event sink execution annotation", () => {
  it("publishes live execution state on the tool row and clears it with the turn", async () => {
    const { services } = await makeServices("execution-annotator")
    const folder = mkdtempSync(join(tmpdir(), "codevisor-execution-annotator-"))
    tempDirs.push(folder)
    const project = await run(services.db.createProject({ folderPath: folder }))
    const session = await run(
      services.db.createSession({ projectId: project.id, harnessId: "codex" })
    )
    const fanout = await run(makeEventFanout)
    const published: Array<EventEnvelope> = []
    fanout.subscribe((event) => published.push(event))
    const sink = sessionEventSink(services, fanout, "execution-annotator", session.id)
    const emit = (payload: Record<string, unknown>) =>
      sink({ kind: "session.output", subjectId: session.id, payload })
    await sink({
      kind: "session.updated",
      subjectId: session.id,
      payload: { turnId: "turn-1", turnState: "started" }
    })
    await emit({ kind: "codevisor_execution", argsHash: argsHash(args), execution: running })
    await emit({
      sessionUpdate: "tool_call",
      toolCallId: "call-1",
      title: "codevisor.execute",
      status: "in_progress",
      rawInput: args
    })
    await emit({ kind: "codevisor_execution", argsHash: argsHash(args), execution: completed })
    await emit({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed" })

    const rows = published
      .map((event) => event.payload)
      .filter((payload) => field(payload, "toolCallId") === "call-1")
    expect(rows.map((row) => field(row, "_meta"))).toEqual([
      undefined,
      { codevisorExecution: running },
      { codevisorExecution: completed },
      { codevisorExecution: completed }
    ])
    expect(rows.at(-1)).toMatchObject({ isSnapshot: true, status: "completed", rawInput: args })
    expect(published.some((event) => JSON.stringify(event).includes("codevisor_execution"))).toBe(
      false
    )

    await sink({
      kind: "session.updated",
      subjectId: session.id,
      payload: { turnId: "turn-1", turnState: "ended", stopReason: "end_turn" }
    })
    const before = published.length
    await emit({ kind: "codevisor_execution", argsHash: argsHash(args), execution: running })
    expect(published).toHaveLength(before)
  })
})

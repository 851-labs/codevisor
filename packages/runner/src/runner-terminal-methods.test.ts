import type { TerminalClientFrame } from "@codevisor/api"
import {
  makeTerminalManager,
  type TerminalManager,
  type TerminalManagerService
} from "@codevisor/terminal"
import { Effect } from "effect"
import { expect, it } from "vitest"

import { connectedRunner, idleRuntime, run } from "./test-support.js"

type Call = readonly [string, ReadonlyArray<unknown>]

const request = { sessionId: "chat:pane", cwd: "/w", cols: 80, rows: 24 }
const response = { terminalId: "t-1", websocketPath: "/v1/terminals/t-1/socket", nextOutputSeq: 1 }
const frame: TerminalClientFrame = { type: "input", clientId: "c", clientSeq: 1, data: "ls\r" }

const cases: ReadonlyArray<
  readonly [
    keyof TerminalManagerService,
    (terminals: TerminalManagerService) => Effect.Effect<unknown, unknown>,
    ReadonlyArray<unknown>,
    unknown
  ]
> = [
  [
    "createTerminal",
    (t) => t.createTerminal(request, { TERM: "vt100" }),
    [request, { TERM: "vt100" }],
    response
  ],
  ["handleClientFrame", (t) => t.handleClientFrame("t-1", frame), ["t-1", frame], undefined],
  ["closeTerminal", (t) => t.closeTerminal("t-1"), ["t-1"], undefined],
  ["closeTerminalForSession", (t) => t.closeTerminalForSession("chat:pane"), ["chat:pane"], true],
  [
    "closeTerminalsForSessionPrefix",
    (t) => t.closeTerminalsForSessionPrefix("chat:"),
    ["chat:"],
    2
  ],
  ["readScreen", (t) => t.readScreen("t-1", "vt"), ["t-1", "vt"], "screen"]
]

it("carries every terminal method's arguments to the runner and its result back", async () => {
  const calls: Call[] = []
  const fixture = connectedRunner(idleRuntime, { makeTerminals: () => recordingTerminals(calls) })

  for (const [method, invoke, args, result] of cases) {
    calls.length = 0
    await expect(run(invoke(fixture.terminals)), method).resolves.toEqual(result)
    expect(calls, method).toEqual([[method, args]])
  }
})

it("fails with the terminal error the runner hit", async () => {
  const fixture = connectedRunner(idleRuntime)

  const failure = await run(Effect.flip(fixture.terminals.readScreen("missing", "text")))

  expect(failure).toMatchObject({
    _tag: "TerminalError",
    operation: "readScreen",
    message: "Terminal not found: missing"
  })
})

const recordingTerminals = (calls: Call[]): TerminalManager => {
  const answer =
    <A>(name: string, result: A) =>
    (...args: ReadonlyArray<unknown>) =>
      Effect.sync(() => {
        calls.push([name, args])
        return result
      })
  return {
    ...makeTerminalManager(),
    createTerminal: answer("createTerminal", response),
    handleClientFrame: answer("handleClientFrame", undefined),
    closeTerminal: answer("closeTerminal", undefined),
    closeTerminalForSession: answer("closeTerminalForSession", true),
    closeTerminalsForSessionPrefix: answer("closeTerminalsForSessionPrefix", 2),
    readScreen: answer("readScreen", "screen")
  }
}

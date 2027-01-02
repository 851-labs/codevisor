import {
  harnessCatalog,
  routedEventSink,
  type AgentRuntimeService,
  type HarnessAccountContext
} from "@codevisor/agent-runtime"
import type { SessionConfigOption } from "@codevisor/api"
import { Effect } from "effect"
import { expect, it } from "vitest"

import { connectedRunner, run } from "./test-support.js"

type Call = readonly [string, ReadonlyArray<unknown>]

const account: HarnessAccountContext = { id: "account-1", profileKind: "default" }
const option: SessionConfigOption = {
  id: "model",
  name: "Model",
  currentValue: "pro",
  options: [{ name: "Pro", value: "pro" }]
}
const usage = {
  harnessId: "codex",
  state: "available" as const,
  windows: [],
  fetchedAt: "2026-12-02T00:00:00.000Z"
}
const metadata = { sessionId: "agent-1", configOptions: [option] }
const goal = {
  objective: "ship",
  status: "active" as const,
  tokenBudget: null,
  tokensUsed: 0,
  timeUsedSeconds: 0,
  createdAt: "2026-12-02T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z"
}
const gateway = { name: "codevisor", url: "http://127.0.0.1:1/mcp", bearerToken: "t" }
const sink = routedEventSink("chat-1", () => undefined)
const sentAccount = expect.objectContaining({ id: "account-1", profileKind: "default" })

const cases: ReadonlyArray<
  readonly [
    string,
    (runtime: AgentRuntimeService) => Effect.Effect<unknown, unknown>,
    ReadonlyArray<unknown>,
    unknown
  ]
> = [
  ["refreshHarnessVersions", (r) => r.refreshHarnessVersions(["codex"]), [["codex"]], undefined],
  [
    "listAgentSessions",
    (r) => r.listAgentSessions("codex", account, { titles: true }),
    ["codex", sentAccount, { titles: true }],
    [{ sessionId: "s", cwd: "/w" }]
  ],
  [
    "placeConfigValue",
    (r) => r.placeConfigValue("codex", option, "pro"),
    ["codex", option, "pro"],
    "pro"
  ],
  [
    "readHarnessUsageLimits",
    (r) => r.readHarnessUsageLimits("codex", "/w", account),
    ["codex", "/w", sentAccount],
    usage
  ],
  [
    "createAgentSession",
    (r) => r.createAgentSession("codex", "/w", sink, account, gateway, { bot: true }),
    ["codex", "/w", expect.any(Function), sentAccount, gateway, { bot: true }],
    "agent-1"
  ],
  [
    "loadAgentSession",
    (r) => r.loadAgentSession("codex", "agent-1", "/w", sink, undefined, undefined, undefined),
    ["codex", "agent-1", "/w", expect.any(Function), undefined, undefined, undefined],
    metadata
  ],
  [
    "inspectHarness",
    (r) => r.inspectHarness("codex", "/w", undefined, { model: "pro" }),
    ["codex", "/w", undefined, { model: "pro" }],
    metadata
  ],
  [
    "readHarnessFingerprint",
    (r) => r.readHarnessFingerprint("codex", "/w", account),
    ["codex", "/w", sentAccount],
    { program: "a", project: "b" }
  ],
  [
    "prompt",
    (r) => r.prompt("agent-1", "hi"),
    ["agent-1", { text: "hi" }],
    { stopReason: "end_turn" }
  ],
  [
    "steer",
    (r) => r.steer?.("agent-1", "more", "steer-1") ?? Effect.die("missing"),
    ["agent-1", { text: "more" }, "steer-1"],
    true
  ],
  [
    "cancel",
    (r) => r.cancel("agent-1", { forRestart: true }),
    ["agent-1", { forRestart: true }],
    { runtimeState: "reusable" }
  ],
  [
    "interruptStep",
    (r) => r.interruptStep?.("agent-1") ?? Effect.die("missing"),
    ["agent-1"],
    true
  ],
  [
    "withdrawSteer",
    (r) => r.withdrawSteer?.("agent-1", "steer-1") ?? Effect.die("missing"),
    ["agent-1", "steer-1"],
    true
  ],
  [
    "pauseForRestart",
    (r) => r.pauseForRestart?.("agent-1") ?? Effect.die("missing"),
    ["agent-1"],
    { runtimeState: "retire", resumesInterruptedTurn: true }
  ],
  [
    "closeAgentSession",
    (r) => r.closeAgentSession("agent-1", { forRestart: true }),
    ["agent-1", { forRestart: true }],
    undefined
  ],
  ["setMode", (r) => r.setMode("agent-1", "plan"), ["agent-1", "plan"], undefined],
  [
    "setConfigOption",
    (r) => r.setConfigOption("agent-1", "model", "pro"),
    ["agent-1", "model", "pro"],
    [option]
  ],
  [
    "setGoal",
    (r) => r.setGoal("agent-1", { objective: "ship" }),
    ["agent-1", { objective: "ship" }],
    goal
  ],
  ["clearGoal", (r) => r.clearGoal("agent-1"), ["agent-1"], undefined],
  [
    "answerQuestion",
    (r) => r.answerQuestion("agent-1", "q-1", { outcome: "cancelled" }),
    ["agent-1", "q-1", { outcome: "cancelled" }],
    undefined
  ],
  [
    "replyToQuestion",
    (r) => r.replyToQuestion("agent-1", "q-1", { text: "yes" }),
    ["agent-1", "q-1", { text: "yes" }],
    true
  ],
  ["readSessionContext", (r) => r.readSessionContext("agent-1"), ["agent-1"], undefined],
  ["stopTask", (r) => r.stopTask("agent-1", "task-1"), ["agent-1", "task-1"], true],
  [
    "readTaskOutput",
    (r) => r.readTaskOutput("agent-1", "task-1", 20),
    ["agent-1", "task-1", 20],
    ["line"]
  ],
  [
    "probeHarnessAuth",
    (r) => r.probeHarnessAuth("codex", account),
    ["codex", sentAccount],
    { state: "authenticated", methods: [], canLogout: true }
  ],
  [
    "authenticateHarness",
    (r) => r.authenticateHarness("codex", "chatgpt", account),
    ["codex", "chatgpt", sentAccount],
    undefined
  ],
  ["logoutHarness", (r) => r.logoutHarness("codex", undefined), ["codex", undefined], undefined]
]

it("carries every runtime method's arguments to the runner and its result back", async () => {
  const calls: Call[] = []
  const fixture = connectedRunner(() => recordingRuntime(calls))

  for (const [method, invoke, args, result] of cases) {
    calls.length = 0
    await expect(run(invoke(fixture.runtime)), method).resolves.toEqual(result)
    expect(calls, method).toEqual([[method, args]])
  }
})

const recordingRuntime = (calls: Call[]): AgentRuntimeService => {
  const answer =
    <A>(name: string, result: A) =>
    (...args: ReadonlyArray<unknown>) =>
      Effect.sync(() => {
        calls.push([name, args])
        return result
      })
  return {
    catalog: harnessCatalog,
    discoverHarnesses: Effect.succeed([]),
    refreshEnvironment: Effect.void,
    refreshHarnessVersions: answer("refreshHarnessVersions", undefined),
    listAgentSessions: answer("listAgentSessions", [{ sessionId: "s", cwd: "/w" }]),
    placeConfigValue: answer("placeConfigValue", "pro"),
    readHarnessUsageLimits: answer("readHarnessUsageLimits", usage),
    createAgentSession: answer("createAgentSession", "agent-1"),
    inspectHarness: answer("inspectHarness", metadata),
    readHarnessFingerprint: answer("readHarnessFingerprint", { program: "a", project: "b" }),
    loadAgentSession: answer("loadAgentSession", metadata),
    prompt: answer("prompt", { stopReason: "end_turn" }),
    steer: answer("steer", true),
    cancel: answer("cancel", { runtimeState: "reusable" as const }),
    interruptStep: answer("interruptStep", true),
    withdrawSteer: answer("withdrawSteer", true),
    pauseForRestart: answer("pauseForRestart", {
      runtimeState: "retire" as const,
      resumesInterruptedTurn: true
    }),
    loadedAgentSessionIds: () => [],
    loadedAgentSessions: () => [],
    closeAgentSession: answer("closeAgentSession", undefined),
    setMode: answer("setMode", undefined),
    setConfigOption: answer("setConfigOption", [option]),
    setGoal: answer("setGoal", goal),
    clearGoal: answer("clearGoal", undefined),
    answerQuestion: answer("answerQuestion", undefined),
    replyToQuestion: answer("replyToQuestion", true),
    readSessionContext: answer("readSessionContext", undefined),
    stopTask: answer("stopTask", true),
    readTaskOutput: answer("readTaskOutput", ["line"]),
    probeHarnessAuth: answer("probeHarnessAuth", {
      state: "authenticated" as const,
      methods: [],
      canLogout: true
    }),
    authenticateHarness: answer("authenticateHarness", undefined),
    logoutHarness: answer("logoutHarness", undefined)
  }
}

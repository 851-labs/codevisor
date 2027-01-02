const thread = { threadId: "$thread" }
const item = (kind, value) => ({
  notify: `item/${kind}`,
  params: { ...thread, turnId: "$turn", item: value }
})

export const notify = (method, params = {}) => ({
  notify: method,
  params: { ...thread, ...params }
})
export const startedItem = (value) => item("started", value)
export const completedItem = (value) => item("completed", value)
export const done = (turn = {}) =>
  notify("turn/completed", { turn: { id: "$turn", status: "completed", ...turn } })

const says = (text, id = "message-1") =>
  notify("item/agentMessage/delta", { itemId: id, delta: text })

export const models = [
  {
    model: "gpt-a",
    displayName: "GPT A",
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "xhigh" }],
    serviceTiers: [{ id: "priority" }]
  },
  { model: "gpt-hidden", hidden: true },
  {
    model: "gpt-b",
    supportedReasoningEfforts: [{ reasoningEffort: "high" }],
    defaultReasoningEffort: "high"
  }
]

export const skills = [
  {
    name: "review",
    path: "/skills/review",
    description: " Reviews code ",
    scope: "user",
    enabled: true
  },
  {
    name: "deploy",
    path: "/skills/deploy",
    interface: { shortDescription: "Ships" },
    pluginId: "p"
  },
  { name: "hidden", path: "/skills/hidden", scope: "system" },
  { name: "pdf:pdf", path: "/skills/pdf" },
  { name: "off", path: "/skills/off", enabled: false }
]

const longCommand = `echo ${"x".repeat(120)}\nsecond`

export const everyItem = [
  startedItem({ type: "reasoning", id: "r1" }),
  notify("item/reasoning/summaryTextDelta", { itemId: "r1", delta: "Thinking" }),
  startedItem({ type: "agentMessage", id: "message-1", phase: "commentary" }),
  says("Looking "),
  completedItem({ type: "agentMessage", id: "message-1", phase: "final_answer", text: "Looking " }),
  startedItem({ type: "commandExecution", id: "c1", command: longCommand, processId: "7" }),
  completedItem({
    type: "commandExecution",
    id: "c1",
    status: "completed",
    exitCode: 0,
    aggregatedOutput: "ok"
  }),
  startedItem({ type: "commandExecution", id: "c2", command: "false" }),
  completedItem({
    type: "commandExecution",
    id: "c2",
    command: "false",
    status: "failed",
    exitCode: 1
  }),
  completedItem({ type: "commandExecution", id: "c3", status: "declined" }),
  notify("item/fileChange/patchUpdated", {
    itemId: "f1",
    changes: [{ path: "a.txt", kind: { type: "add" }, diff: "one\ntwo\n" }]
  }),
  notify("item/fileChange/patchUpdated", {
    itemId: "f1",
    changes: [{ path: "a.txt", kind: { type: "add" }, diff: "one\ntwo\nthree\n" }]
  }),
  startedItem({
    type: "fileChange",
    id: "f1",
    changes: [{ path: "a.txt", kind: { type: "add" }, diff: "one\ntwo\nthree\n" }]
  }),
  completedItem({
    type: "fileChange",
    id: "f1",
    status: "completed",
    changes: [
      { path: "a.txt", kind: { type: "add" }, diff: "one\ntwo\nthree\n" },
      { path: "b.txt", kind: { type: "delete" }, diff: "gone\n" },
      { path: "c.txt", kind: { type: "update" }, diff: "@@ -1,2 +1,2 @@\n-old\n+new\n same\n" }
    ]
  }),
  startedItem({
    type: "mcpToolCall",
    id: "m1",
    server: "files",
    tool: "read",
    arguments: { path: "x" }
  }),
  completedItem({ type: "mcpToolCall", id: "m1", status: "completed", result: { text: "body" } }),
  startedItem({ type: "mcpToolCall", id: "m2", server: "files", tool: "read", arguments: null }),
  completedItem({
    type: "mcpToolCall",
    id: "m2",
    status: "failed",
    result: null,
    error: { message: "no" }
  }),
  startedItem({ type: "webSearch", id: "w1", query: "" }),
  completedItem({ type: "webSearch", id: "w1", query: "blood language" }),
  startedItem({ type: "imageGeneration", id: "i1" }),
  completedItem({
    type: "imageGeneration",
    id: "i1",
    status: "completed",
    result: "aGk=",
    savedPath: "/tmp/i.png"
  }),
  startedItem({ type: "imageGeneration", id: "i2" }),
  completedItem({ type: "imageGeneration", id: "i2", status: "failed", failure: { code: "x" } }),
  startedItem({ type: "plan", id: "p1" }),
  completedItem({ type: "plan", id: "p1", text: "# Plan" }),
  notify("turn/plan/updated", {
    plan: [
      { step: "First", status: "completed" },
      { step: "Second", status: "inProgress" },
      { step: "Third", status: "pending" }
    ]
  }),
  startedItem({ type: "contextCompaction", id: "k1" }),
  completedItem({ type: "contextCompaction", id: "k1" }),
  notify("thread/tokenUsage/updated", {
    tokenUsage: {
      total: {
        inputTokens: 10,
        cachedInputTokens: 4,
        outputTokens: 5,
        reasoningOutputTokens: 1,
        totalTokens: 15
      },
      last: {
        totalTokens: 12,
        inputTokens: 9,
        cachedInputTokens: 3,
        outputTokens: 3,
        reasoningOutputTokens: 1
      },
      modelContextWindow: 1000
    }
  }),
  notify("account/rateLimits/updated", {
    rateLimits: {
      limitId: "codex",
      planType: "pro",
      primary: { usedPercent: 12.5, windowDurationMins: 300, resetsAt: 1_800_000_000 },
      secondary: { usedPercent: 101, windowDurationMins: 10_080, resetsAt: 1_800_100_000 },
      credits: { hasCredits: true, unlimited: false, balance: 3 }
    }
  }),
  notify("account/rateLimits/updated", {
    rateLimits: { limitId: "other", primary: { usedPercent: 1 } }
  }),
  notify("something/unknown", {}),
  completedItem({ type: "agentMessage", id: "message-2", delivery: "async", text: "By the way" }),
  says("Done.", "message-3"),
  done()
]

const subThread = (method, params) => ({ notify: method, params: { threadId: "sub-1", ...params } })

export const subAgents = [
  startedItem({
    type: "collabAgentToolCall",
    id: "spawn-1",
    tool: "spawnAgent",
    prompt: "Look through every file in the repository and list problems\nwith detail",
    model: "gpt-b",
    receiverThreadIds: []
  }),
  completedItem({
    type: "collabAgentToolCall",
    id: "spawn-1",
    tool: "spawnAgent",
    status: "completed",
    receiverThreadIds: ["sub-1"]
  }),
  subThread("item/agentMessage/delta", { itemId: "sm", delta: "sub says" }),
  subThread("item/started", {
    item: { type: "commandExecution", id: "sc", command: "ls", processId: "9" }
  }),
  subThread("turn/started", { turn: { id: "sub-turn" } }),
  subThread("item/completed", {
    item: { type: "commandExecution", id: "sc", command: "ls", status: "completed" }
  }),
  startedItem({
    type: "collabAgentToolCall",
    id: "close-1",
    tool: "closeAgent",
    receiverThreadIds: ["sub-1"]
  }),
  completedItem({
    type: "collabAgentToolCall",
    id: "close-1",
    tool: "closeAgent",
    status: "completed",
    receiverThreadIds: ["sub-1"]
  }),
  startedItem({
    type: "subAgentActivity",
    id: "act-1",
    kind: "started",
    agentThreadId: "sub-2",
    agentPath: "agents/fix_the-bug"
  }),
  startedItem({
    type: "subAgentActivity",
    id: "act-2",
    kind: "interacted",
    agentThreadId: "sub-2"
  }),
  completedItem({
    type: "subAgentActivity",
    id: "act-3",
    kind: "completed",
    agentThreadId: "sub-2"
  }),
  startedItem({
    type: "subAgentActivity",
    id: "act-4",
    kind: "interacted",
    agentThreadId: "sub-3",
    agentPath: ""
  }),
  completedItem({
    type: "subAgentActivity",
    id: "act-5",
    kind: "interrupted",
    agentThreadId: "sub-3"
  }),
  done()
]

export const goals = [
  notify("thread/goal/updated", {
    turnId: "$turn",
    goal: {
      objective: "Ship",
      status: "active",
      createdAt: 1,
      updatedAt: 2,
      tokensUsed: 5,
      timeUsedSeconds: 1
    }
  }),
  notify("thread/goal/updated", {
    turnId: "$turn",
    goal: {
      objective: "Ship",
      status: "active",
      createdAt: 1,
      updatedAt: 3,
      tokensUsed: 9,
      timeUsedSeconds: 2
    }
  }),
  notify("thread/goal/updated", { turnId: "$turn", goal: { objective: "Ship", status: "odd" } }),
  done()
]

export const base = { models, skills, turns: { "": [done()] } }

export const approvals = [
  startedItem({ type: "commandExecution", id: "c1", command: "rm -rf build" }),
  { ask: "item/commandExecution/requestApproval", params: { itemId: "c1" } },
  startedItem({ type: "fileChange", id: "f1", changes: [{ path: "src/a.ts", diff: "" }] }),
  { ask: "item/fileChange/requestApproval", params: { itemId: "f1" } },
  { ask: "item/permissions/requestApproval", params: {} },
  { ask: "item/other/requestApproval", params: {} },
  done()
]

export const endless = [
  startedItem({ type: "commandExecution", id: "c1", command: "sleep 9", processId: "44" })
]
export const interruptible = {
  turns: { long: endless, "": [done()] },
  responses: { "turn/interrupt": { after: [done({ status: "interrupted" })] } }
}
export const isRunning = ({ payload }) => payload?.toolCallId === "c1"

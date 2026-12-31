import { base, begun, ends, says, tell, turn } from "./muse-scripts.mjs"
import { scenariosFor, sleepAWhile } from "./scenarios.mjs"

const { same, open, say, conversation, play } = scenariosFor("muse-code", base, "muse-1")

const pick = (side, option, value) => side.ask(side.agents.setConfigOption("muse-1", option, value))
const refusal = (message, more = {}) => ({ error: { code: 1, message, ...more } })

conversation("changes the model and the reasoning", {}, async (side) => [
  await pick(side, "thought_level", "high"),
  await pick(side, "model", "glow"),
  await pick(side, "thought_level", "none"),
  await pick(side, "thought_level", "high"),
  await pick(side, "model", "ember"),
  await pick(side, "thought_level", "low"),
  await pick(side, "model", "nobody"),
  await pick(side, "speed", "fast"),
  await side.ask(side.agents.setMode("muse-1", "plan")),
  await side.ask(side.agents.setGoal("muse-1", { objective: "Win" })),
  await side.ask(side.agents.readSessionContext("muse-1")),
  await say(side, "hello")
])

conversation(
  "reports a change Muse refuses",
  { responses: { "session/setModel": refusal("No"), "session/setReasoningEffort": refusal("No") } },
  async (side) => [
    await pick(side, "model", "glow"),
    await pick(side, "thought_level", "low"),
    await say(side, "hello")
  ]
)

conversation(
  "follows changes made elsewhere",
  {
    responses: {
      "skill/list": [
        { result: {} },
        { result: { skills: [{ selector: "tidy", source: "project" }] } }
      ]
    },
    turns: {
      "": turn(
        tell("session/reasoningEffortChanged", { reasoningEffort: "high" }),
        tell("session/modelChanged", { modelId: "glow" }),
        tell("session/modelChanged", {}),
        tell("session/reasoningEffortChanged", {}),
        tell("session/modelChanged", { modelId: "unknown" }),
        tell("skill/changed"),
        { wait: 100 }
      )
    }
  },
  (side) => say(side, "hello")
)

conversation(
  "keeps its skills when they can't be read again",
  {
    responses: { "skill/list": [{ result: {} }, refusal("No")] },
    turns: { "": turn(tell("skill/changed"), { wait: 100 }, says("Hello")) }
  },
  (side) => say(side, "hello")
)

const windows = {
  both: {
    usage: {
      window: { usedPercent: 12.5, windowDurationMins: 300, resetsAtMs: 1_790_000_000_000 },
      weekly: { usedPercent: 130, windowDurationMins: 10080 }
    }
  },
  "one, plainly": { window: { usedPercent: -3 }, weekly: {} },
  none: {}
}
const limits = (side) => side.ask(side.agents.readHarnessUsageLimits("muse-code", side.folder))

for (const [name, result] of Object.entries(windows)) {
  same(`reads usage limits: ${name}`, { responses: { "usage/read": { result } } }, limits)
  conversation(
    `reports usage limits after a turn: ${name}`,
    { responses: { "usage/read": { result } }, turns: { "": [begun, ends()] } },
    async (side) => {
      const said = await say(side, "hello")
      await sleepAWhile()
      return said
    }
  )
}

same("can't read usage limits", { responses: { "usage/read": refusal("No") } }, limits)

const probe = (side) => side.ask(side.agents.probeHarnessAuth("muse-code"))

for (const [name, response] of Object.entries({
  "signed in": {},
  "signed in with a key from outside": { result: { state: "envKey" } },
  "signed out": { result: { state: "loggedOut" } },
  "in no need of a sign-in": { result: { state: "loggedOut", credentialRequired: false } },
  "in an unknown state": { result: {} },
  "not answering": refusal("Try later")
})) {
  same(`finds Muse ${name}`, { responses: { "account/read": response } }, probe)
}

same(
  "finds Muse broken",
  { responses: { initialize: { before: [{ stderr: "It fell over\n" }, { exit: 1 }] } } },
  probe
)
same(
  "finds Muse without its settings",
  { responses: { initialize: { before: [{ exit: 3 }] } } },
  probe
)
same(
  "finds an old Muse",
  { hello: { serverInfo: { version: "1.0" } }, unlogged: ["initialized"] },
  probe
)

same("doesn't sign in or out", {}, async (side) => [
  await side.ask(side.agents.authenticateHarness("muse-code", "any")),
  await side.ask(side.agents.logoutHarness("muse-code"))
])

const saved = (sessionId, more = {}) => ({
  sessionId,
  workspaceRoot: "/work",
  updatedAt: "2026-05-01T00:00:00.000Z",
  ...more
})
const pages = [
  {
    result: {
      sessions: [
        saved("a", { name: "Named", title: "Titled" }),
        saved("b", { title: "Titled", kind: "root" }),
        saved("c", { firstUserPrompt: "Asked", updatedAt: "2026-06-01T00:00:00.000Z" }),
        saved("d", { kind: "subagent" }),
        saved("e", { workspaceRoot: null }),
        { workspaceRoot: "/work" }
      ],
      nextCursor: "more"
    }
  },
  { result: { sessions: [saved("f")], nextCursor: "" } }
]
const list = (side, options) =>
  side.ask(side.agents.listAgentSessions("muse-code", undefined, options))

same("lists saved chats", { responses: { "session/list": pages } }, (side) => list(side))
same("lists the latest saved chats", { responses: { "session/list": pages } }, (side) =>
  list(side, { limit: 2 })
)
same("can't list saved chats", { responses: { "session/list": refusal("No") } }, (side) =>
  list(side)
)

same("inspects Muse", {}, async (side) => [
  await side.ask(side.agents.inspectHarness("muse-code", side.folder)),
  await open(side)
])

void play("Setting Muse up")

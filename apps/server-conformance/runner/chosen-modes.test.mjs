import { configOptions, modes, say } from "./acp-scripts.mjs"
import { idle, init, reply } from "./claude-scripts.mjs"
import { base as codexBase } from "./codex-scripts.mjs"
import { scenariosFor } from "./scenarios.mjs"

const codex = scenariosFor("codex", { ...codexBase, threadName: "Named" }, "thread-1")
const claude = scenariosFor("claude-code", { turns: { "": [init(), ...reply(), ...idle] } })
const acp = scenariosFor(
  "goose",
  {
    hello: { agentCapabilities: { loadSession: true } },
    turns: { "": [say("Hello"), { stop: "end_turn" }] }
  },
  "session-1"
)

const inMode = (mode, more = {}) => ({ configSelections: { mode }, ...more })

const reopen = async (side, harness, options) => {
  const { agents, folder, sink, session } = side
  await side.ask(agents.closeAgentSession(session))
  const loaded = await side.ask(
    agents.loadAgentSession(harness, session, folder, sink, undefined, undefined, options)
  )
  await side.untilQuiet()
  return loaded
}

const keepsMode = ({ same, open, say: tell }, harness, mode, script = {}) =>
  same("starts and reopens a chat in its mode", script, async (side) => [
    await open(side, inMode(mode)),
    await tell(side, "one"),
    await reopen(side, harness, inMode(mode)),
    await tell(side, "two")
  ])

const holdsBack = ({ same, open }, mode, why, script = {}) =>
  same(`opens nothing when the mode ${why}`, script, async (side) => [
    await open(side, inMode(mode)),
    side.agents.loadedAgentSessions()
  ])

keepsMode(codex, "codex", "read-only")
holdsBack(codex, "retired", "is gone")
codex.same("forks a chat in its mode", {}, async (side) => [
  await codex.open(side, inMode("read-only", { forkFrom: "thread-0" }))
])
codex.same("starts an agent that may only ask", {}, async (side) => [
  await codex.open(side, inMode("access:ask")),
  await codex.say(side, "one")
])
codex.same("starts a bot in its mode", {}, async (side) => [
  await codex.open(side, inMode("read-only", { bot: true })),
  await codex.say(side, "one")
])
codex.same("resumes an interrupted turn in the chosen mode", {}, async (side) => {
  await codex.open(side)
  const turn = { modeId: "agent-full-access", notice: "Updated", stoppedTasks: [] }
  return [
    await reopen(side, "codex", inMode("read-only", { resumeInterruptedTurn: turn })),
    await reopen(side, "codex", inMode("access:ask", { resumeInterruptedTurn: turn }))
  ]
})
codex.same("leaves the mode out of what a new chat can't use", {}, async (side) =>
  side.ask(
    side.agents.inspectHarness("codex", side.folder, undefined, {
      mode: "read-only",
      modeBeforePlan: "agent",
      model: "gone"
    })
  )
)

keepsMode(claude, "claude-code", "default")
holdsBack(claude, "default", "is refused", {
  responses: { set_permission_mode: { error: "Not allowed here" } }
})

keepsMode(acp, "goose", "plan", { session: { modes, configOptions } })
holdsBack(acp, "plan", "is refused", {
  session: { modes },
  responses: { "session/set_mode": { error: { code: -32603, message: "No such mode" } } }
})
holdsBack(acp, "read-only", "was never there")

void codex.play("Codex in a chosen mode")
void claude.play("Claude Code in a chosen mode")
void acp.play("An ACP agent in a chosen mode")

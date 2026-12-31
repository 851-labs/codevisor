import { say } from "./acp-scripts.mjs"
import { scenariosFor } from "./scenarios.mjs"

const harness = "goose"
const base = { turns: { "": [say("Hello"), { stop: "end_turn" }] } }
const { same, open, say: tell, play } = scenariosFor(harness, base, "session-1")

const account = { id: "work", profileKind: "managed", env: { MINE: "yes" }, unsetEnv: ["HIDDEN"] }
const signInNeeded = { code: -32000, message: "Authentication required" }
const authMethods = [
  { id: "key", name: "API key", description: "Paste a key" },
  { id: "browser", name: "Browser", description: null },
  { id: "elsewhere", name: "Elsewhere", _meta: { external_provider: true } },
  { id: "terminal", name: "Terminal", type: "terminal", args: ["login"] }
]
const canLogOut = { agentCapabilities: { auth: { logout: {} } } }

same("probes an agent that needs no account", {}, (side) =>
  side.ask(side.agents.probeHarnessAuth(harness, account))
)

same(
  "probes a signed-in agent and removes the chat it made",
  {
    hello: {
      authMethods,
      agentCapabilities: { ...canLogOut.agentCapabilities, sessionCapabilities: { delete: {} } }
    }
  },
  (side) => side.ask(side.agents.probeHarnessAuth(harness))
)

same(
  "probes a signed-out agent",
  { hello: { authMethods }, responses: { "session/new": { error: signInNeeded } } },
  (side) => side.ask(side.agents.probeHarnessAuth(harness))
)

same(
  "signs in and out",
  {
    hello: { authMethods, ...canLogOut },
    responses: { authenticate: [{ result: {} }, { error: { code: -32603, message: "Wrong key" } }] }
  },
  async (side) => [
    await side.ask(side.agents.authenticateHarness(harness, "key", account)),
    await side.ask(side.agents.logoutHarness(harness, account))
  ]
)

same(
  "explains a sign-in that fails",
  {
    hello: { authMethods },
    responses: { authenticate: { error: { code: -32603, message: "Internal error: Wrong key" } } }
  },
  async (side) => [
    await side.ask(side.agents.authenticateHarness(harness, "key")),
    await side.ask(side.agents.logoutHarness(harness))
  ]
)

same(
  "signs in through the agent's own account when a chat needs it",
  {
    hello: { authMethods },
    responses: { "session/new": [{ error: signInNeeded }, { result: { sessionId: "session-1" } }] }
  },
  async (side) => [await open(side), await tell(side, "hello")]
)

same(
  "gives up when signing in doesn't help",
  { hello: { authMethods }, responses: { "session/new": { error: signInNeeded } } },
  (side) => open(side)
)

const saved = (id, more = {}) => ({ sessionId: id, cwd: "$here", ...more })
const canList = { agentCapabilities: { sessionCapabilities: { list: {} } } }
const pages = [
  {
    result: {
      sessions: [
        saved("a", { title: "First", updatedAt: "2026-05-01T10:00:00Z" }),
        saved("b", { title: null, updatedAt: null })
      ],
      nextCursor: "two"
    }
  },
  { result: { sessions: [saved("c", { cwd: "/elsewhere" })], nextCursor: "three" } },
  { result: { sessions: [saved("d")], nextCursor: "three" } }
]

for (const [name, options] of Object.entries({
  all: undefined,
  "a few": { limit: 2 },
  "one page of the": { limit: 3 }
})) {
  same(
    `lists ${name} saved chats`,
    { hello: canList, responses: { "session/list": pages } },
    (side) => side.ask(side.agents.listAgentSessions(harness, account, options))
  )
}

same(
  "explains when saved chats can't be listed",
  { responses: { "session/list": { error: { code: -32601, message: "Method not found" } } } },
  (side) => side.ask(side.agents.listAgentSessions(harness))
)

same("has no usage limits to show", {}, (side) =>
  side.ask(side.agents.readHarnessUsageLimits(harness, side.folder, account))
)

void play("handles accounts of a plain agent")

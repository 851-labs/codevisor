import { scenariosFor } from "./scenarios.mjs"

const { same, open, play } = scenariosFor("pi", {}, "pi-1")

const models = [
  { id: "gpt-6", name: "GPT-6", provider: "openai-codex", contextWindow: 272000 },
  { id: "sonnet", provider: "anthropic" },
  { id: "grok", name: "Grok", provider: "xai_api" },
  { id: "nameless" }
]
const pick = (side, id, value) => side.ask(side.agents.setConfigOption("pi-1", id, value))

same(
  "changes the model and the thinking",
  {
    responses: {
      get_available_models: { data: { models } },
      set_model: [{ data: models[1] }, { data: {} }, { error: "Unknown model" }],
      get_available_thinking_levels: [
        { data: { levels: ["low", "medium"] } },
        { data: { levels: ["off", "xhigh", "max", "odd", 3] } },
        { data: {} }
      ],
      get_state: [
        { data: { sessionId: "pi-1", model: models[0], thinkingLevel: "medium" } },
        { data: { thinkingLevel: "xhigh" } },
        { data: {} }
      ],
      set_thinking_level: [{ data: null }, { error: "Not that one" }]
    }
  },
  async (side) => [
    await open(side),
    await pick(side, "model", "anthropic/sonnet"),
    await pick(side, "thought_level", "max"),
    await pick(side, "thought_level", "low"),
    await pick(side, "model", "openai/gpt/6"),
    await pick(side, "model", "openai/gpt-6"),
    await pick(side, "model", "nonsense"),
    await pick(side, "model", "/x"),
    await pick(side, "speed", "fast"),
    await side.ask(side.agents.setMode("pi-1", "plan")),
    await side.ask(side.agents.setGoal("pi-1", { objective: "Win" })),
    await side.ask(side.agents.clearGoal("pi-1")),
    await side.ask(side.agents.readSessionContext("pi-1")),
    side.agents.loadedAgentSessions()
  ]
)

const commands = [
  { source: "skill", name: "skill:tidy", description: " Tidies ", location: "user" },
  { source: "skill", name: "skill:build", location: "project" },
  { source: "skill", name: "skill:odd", location: "moon", description: "" },
  { source: "skill", name: "unprefixed" },
  { source: "skill", name: "skill:computer-use" },
  { source: "builtin", name: "help" }
]

for (const [name, script] of Object.entries({
  "with everything": { responses: { get_commands: { data: { commands } } } },
  "without skills": { responses: { get_commands: { error: "Unknown command" } } },
  "without models": {
    responses: {
      get_state: { data: { sessionId: "pi-1" } },
      get_available_models: { data: {} },
      get_available_thinking_levels: { data: { levels: [] } }
    }
  },
  "that is too old": { responses: { get_available_thinking_levels: { error: "Unknown command" } } },
  "that fails": { responses: { get_state: { error: "It broke" } } },
  "that dies": { dies: "Error: bad settings file\n" },
  "that isn't signed in": { responses: { get_available_models: { data: { models: [] } } } },
  "that can't list models": { responses: { get_available_models: { error: "No network" } } }
})) {
  same(`inspects a Pi ${name}`, script, async (side) => [
    await side.ask(side.agents.inspectHarness("pi", side.folder)),
    await side.ask(side.agents.probeHarnessAuth("pi")),
    await side.ask(side.agents.readHarnessUsageLimits("pi", side.folder)),
    await side.ask(side.agents.authenticateHarness("pi", "key")),
    await side.ask(side.agents.logoutHarness("pi"))
  ])
}

const lines = (...entries) => `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`
const message = (role, content) => ({ type: "message", message: { role, content } })
const header = (id, cwd = "/tmp") => ({ type: "session", id, cwd })

const byId = ({ value }) => value.toSorted((a, b) => (a.sessionId < b.sessionId ? -1 : 1))

same(
  "lists its saved chats",
  {
    files: {
      "home/.pi/agent/sessions/a/one.jsonl": lines(
        header("one"),
        message("assistant", "No"),
        message("user", "  First line \nSecond line"),
        { type: "session_info", name: "Named" }
      ),
      "home/.pi/agent/sessions/a/two.jsonl": lines(
        header("two"),
        message("user", [
          { type: "image" },
          { type: "text", text: "x".repeat(100) },
          { type: "text", text: "more" }
        ])
      ),
      "home/.pi/agent/sessions/b/gone.jsonl": lines(header("gone", "/no/such/folder")),
      "home/.pi/agent/sessions/b/other.jsonl": lines({ type: "other" }),
      "home/.pi/agent/sessions/b/notes.txt": "no",
      "elsewhere/sessions/c/three.jsonl": lines(header("three"))
    }
  },
  async (side) => {
    const account = {
      id: "work",
      profileKind: "managed",
      env: { PI_CODING_AGENT_DIR: `${side.base}/elsewhere` },
      unsetEnv: []
    }
    return [
      byId(await side.ask(side.agents.listAgentSessions("pi"))),
      byId(await side.ask(side.agents.listAgentSessions("pi", account))),
      byId(await side.ask(side.agents.listAgentSessions("pi", undefined, { limit: 0 })))
    ]
  }
)

void play("sets up Pi")

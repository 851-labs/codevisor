import { configOptions, modes, say } from "./acp-scripts.mjs"
import { scenariosFor } from "./scenarios.mjs"

const base = { turns: { "": [say("Hello"), { stop: "end_turn" }] } }
const plain = scenariosFor("goose", base, "session-1")
const gemini = scenariosFor("gemini", base, "session-1")
const kilo = scenariosFor("kilo", base, "session-1")
const autohand = scenariosFor("autohand", base, "session-1")
const auggie = scenariosFor("auggie", base, "session-1")

const skill = (name, words) => `---\nname: ${name}\ndescription: ${words}\n---\n\nDo it.\n`
const files = {
  "home/.claude/skills/tidy/SKILL.md": skill('"Tidy Up"', "Tidies"),
  "home/.agents/skills/both/SKILL.md": skill("both", "From home"),
  "project/.agents/skills/both/SKILL.md": skill("both", "From the project"),
  "project/.claude/skills/plain/SKILL.md": "No header\n",
  "project/.cursor/skills/empty/README.md": "Not a skill\n"
}
const commands = [
  { name: "both", description: "Both places (project skill)" },
  { name: "Tidy Up", description: "Tidies (User skill)" },
  { name: "plain", description: "" },
  { name: "empty", description: "Not one" },
  { name: "compact", description: "Compact the chat" },
  { name: "declared", description: "Declared", _meta: { path: "/x/SKILL.md", scope: "bundled" } },
  { name: "repo", description: "Repo", _meta: { path: "/x/SKILL.md", scope: "repo" } },
  { name: "ext", description: "Ext", _meta: { path: "/x/SKILL.md", scope: "plugin" } },
  { name: "odd", description: "Odd", _meta: { path: "/x/SKILL.md", scope: "moon" } },
  { name: "computer-use", description: "No", _meta: { path: "/x/SKILL.md", scope: "user" } },
  { name: "help", description: "Not a skill" }
]
const announce = (availableCommands) => ({
  update: { sessionUpdate: "available_commands_update", availableCommands }
})

const isSkills = ({ payload }) => payload?.sessionUpdate === "available_skills_update"

plain.conversation(
  "learns the skills an agent announces",
  {
    files,
    responses: { "session/new": { after: [{ wait: 1500 }, announce(commands)] } },
    turns: {
      "": [
        announce(commands),
        announce(commands.slice(0, 2)),
        { wait: 200 },
        announce([]),
        { wait: 200 },
        { stop: "end_turn" }
      ]
    }
  },
  async (side) => {
    await side.untilEvent("the first skills", isSkills)
    return [await plain.say(side, "hello"), side.agents.loadedAgentSessions()]
  }
)

plain.same(
  "waits for skills when a chat is described",
  {
    files,
    hello: { agentCapabilities: { loadSession: true } },
    responses: { "session/load": { before: [announce(commands)] } }
  },
  (side) =>
    side.ask(
      side.agents.loadAgentSession(
        "goose",
        "session-1",
        side.folder,
        side.sink,
        undefined,
        undefined,
        { skillListTimeoutMs: 20_000 }
      )
    )
)

const inspecting = {
  hello: { agentCapabilities: { sessionCapabilities: { delete: {} } } },
  session: { modes, configOptions },
  files,
  responses: {
    "session/new": { after: [announce(commands)] },
    "session/set_config_option": [
      { result: { configOptions: configOptions.slice(0, 2) } },
      { error: { code: -32602, message: "Unknown option" } }
    ]
  }
}

for (const [name, selections] of Object.entries({
  "without choices": undefined,
  "with a choice": { model: "b" },
  "with choices it can't make": { nothing: "b", model: "a", thinking: "medium" },
  "with a choice of mode": { mode: "plan" }
})) {
  plain.same(`inspects an agent ${name}`, inspecting, async (side) => {
    const inspected = await side.ask(
      side.agents.inspectHarness("goose", side.folder, undefined, selections)
    )
    await side.untilAsked("session/delete")
    return inspected
  })
}

plain.same("places a setting", { session: { configOptions } }, async (side) => [
  await side.ask(side.agents.placeConfigValue("goose", configOptions[0], "b")),
  await side.ask(side.agents.placeConfigValue("goose", configOptions[0], "z"))
])

plain.same("ignores choices the agent has no use for", {}, async (side) => [
  await plain.open(side, { bot: true, instructions: "Be a bot" }),
  await plain.say(side, "hello")
])

plain.conversation("has no extra tools for a plain agent", {}, async (side) => [
  await side.ask(side.agents.readSessionContext("session-1")),
  await side.ask(side.agents.stopTask("session-1", "task")),
  await side.ask(side.agents.readTaskOutput("session-1", "task", 5)),
  await side.ask(side.agents.interruptStep("session-1")),
  await side.ask(side.agents.withdrawSteer("session-1", "steer")),
  await plain.say(side, "hello")
])

gemini.conversation("starts Gemini with its rules", {}, (side) => gemini.say(side, "hello"))
kilo.conversation("starts Kilo with its permissions", {}, (side) => kilo.say(side, "hello"))
auggie.conversation("starts Auggie without its agents", {}, (side) => auggie.say(side, "hello"))
autohand.same("needs both of Autohand's programs", { programs: ["autohand-acp"] }, (side) =>
  autohand.open(side)
)
autohand.conversation(
  "starts Autohand's bridge",
  { programs: ["autohand-acp", "autohand"] },
  (side) => autohand.say(side, "hello")
)

for (const [title, { play }] of Object.entries({
  "sets up a plain agent": plain,
  "sets up Gemini": gemini,
  "sets up Kilo": kilo,
  "sets up Auggie": auggie,
  "sets up Autohand": autohand
})) {
  void play(title)
}

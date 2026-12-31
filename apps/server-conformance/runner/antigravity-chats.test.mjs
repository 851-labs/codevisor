import { base, ends, fails, says, turn } from "./antigravity-scripts.mjs"
import { gateway, scenariosFor, sleepAWhile } from "./scenarios.mjs"

const { same, open, say, conversation, play } = scenariosFor("antigravity", base, "agy-1")

const usage = {
  input_tokens: 10,
  output_tokens: 5,
  thinking_tokens: 2,
  cache_read_tokens: 3,
  total_tokens: 20
}

conversation("talks", {}, async (side) => [await say(side, "hi"), await say(side, "again")])

conversation(
  "reports what a turn cost",
  {
    turns: {
      "": [
        says("One"),
        says(" two", { usage: { total_tokens: 12 } }),
        says("", { usage: { total_tokens: 0 } }),
        says("Elsewhere", { conversation_id: "child" }),
        says("No place", { step_index: undefined }),
        { event: "odd" },
        { raw: "not json\n" },
        { step: { step_index: 3, step_type: "odd", state: "DONE" } },
        ends({ usage })
      ]
    }
  },
  (side) => say(side, "go")
)

const outcomes = {
  "a plain failure": fails("It broke"),
  "a failure without words": { result: { status: "ERROR" } },
  "an unknown ending": { result: {} },
  "a sign-in that ended": fails("Authentication required"),
  "a used up quota": fails(
    "RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 2h30m."
  ),
  "another quota": fails("RESOURCE_EXHAUSTED (code 429): Model overloaded."),
  "low credits": fails("Your AI credits balance is too low to continue."),
  "a cancelled turn": { result: { status: "CANCELED" } },
  "an interrupted turn": { result: { status: "INTERRUPTED", usage } },
  "skipped actions": ends({
    denied_actions: [
      { display_name: "Run ls" },
      { action: "write" },
      {},
      "odd",
      { display_name: "" }
    ]
  })
}
for (const [name, ending] of Object.entries(outcomes))
  conversation(`reports ${name}`, { turns: { "": [says("Hm"), ending] } }, (side) =>
    say(side, "go")
  )

conversation(
  "reports a turn whose program quits, then starts it again",
  {
    turns: {
      "": [[says("Hm"), { stderr: "Out of memory\n" }, { exit: 3 }]],
      next: turn(says("Back"))
    }
  },
  async (side) => [await say(side, "go"), await say(side, "next")]
)

conversation(
  "starts again after the program quit between turns",
  { turns: { "": [says("Bye"), ends(), { exit: 0 }] } },
  async (side) => {
    const first = await say(side, "go")
    await sleepAWhile()
    return [first, await say(side, "again")]
  }
)

conversation(
  "reports that it can't start again",
  {
    starts: [[{ event: "init", conversation_id: "agy-1" }], [{ stderr: "Gone\n" }, { exit: 1 }]],
    turns: { "": [says("Bye"), { exit: 2 }] }
  },
  async (side) => [await say(side, "go"), await say(side, "again")]
)

conversation("sends attachments along", {}, (side) =>
  say(side, "look", {
    attachments: [
      { kind: "image", name: "a.png", path: "/a.png", mimeType: "image/png", sizeBytes: 3 }
    ]
  })
)

const waiting = {
  turns: {
    "": [[says("Hm"), { until: "interrupt" }, says("Stopping"), fails("x")], turn(says("Fine"))]
  }
}

conversation("stops when asked", waiting, async (side) => {
  const said = say(side, "go")
  await side.untilEvent("words", ({ payload }) => payload?.content?.text === "Hm")
  return [await side.ask(side.agents.cancel("agy-1")), await said, await say(side, "go")]
})

conversation(
  "stops a program that won't listen",
  {
    turns: { "": [[says("Hm"), { until: "never" }], turn(says("Fine"))], next: turn(says("Fine")) }
  },
  async (side) => {
    const said = say(side, "go")
    await side.untilEvent("words", ({ payload }) => payload?.content?.text === "Hm")
    return [await side.ask(side.agents.cancel("agy-1")), await said, await say(side, "next")]
  }
)

conversation("has nothing to stop", {}, async (side) => [
  await side.ask(side.agents.cancel("agy-1")),
  await say(side, "go"),
  await side.ask(side.agents.cancel("agy-1"))
])

conversation(
  "answers prompts one at a time",
  { turns: { one: turn(says("One"), { wait: 150 }), two: turn(says("Two")) } },
  (side) => {
    const first = say(side, "one")
    const second = say(side, "two")
    return Promise.all([first, second])
  }
)

conversation(
  "closes a working chat",
  { turns: { "": [says("Hm"), { wait: 3000 }] } },
  async (side) => {
    const said = say(side, "go")
    await side.untilEvent("words", ({ payload }) => payload?.content?.text === "Hm")
    return [
      await side.ask(side.agents.closeAgentSession("agy-1")),
      await said,
      await say(side, "again")
    ]
  }
)

const openings = {
  "that quits": { starts: [[{ stderr: "No disk\n" }, { exit: 1 }]] },
  "that quits quietly": { starts: [[{ exit: 0 }]] },
  "that refuses": { starts: [[{ result: { error: "Not logged in" } }]] },
  "that refuses without words": { starts: [[{ result: {} }]] },
  "that says things first": {
    starts: [[{ event: "odd" }, says("Early"), { event: "init", conversation_id: "agy-1" }]]
  },
  "without a name": { starts: [[{ event: "init" }]] },
  "of an old version": { version: { text: "1.2.9\n" } },
  "of an unknown version": { version: { text: "" } },
  "of a newer version": { version: { text: "1.3.0-beta\n" } },
  "without models": { models: { text: "Nothing\n" } },
  "that can't list models": { models: { status: 1, stderr: "Try later" } },
  "that is signed out": { models: { status: 1, stderr: "Please sign in" } }
}
for (const [name, script] of Object.entries(openings))
  same(`opens an Antigravity ${name}`, script, async (side) => [await open(side), await open(side)])

const load = (side, id, ...more) =>
  side.ask(side.agents.loadAgentSession("antigravity", id, side.folder, side.sink, ...more))

same("comes back to a chat", {}, async (side) => {
  const loaded = await load(side, "agy-9")
  side.session = "agy-9"
  return [loaded, await say(side, "hi")]
})
same("can't come back to a chat", { starts: [[{ result: { error: "No such chat" } }]] }, (side) =>
  load(side, "agy-9")
)

const account = (side) => ({
  id: "work",
  profileKind: "managed",
  env: { CODEVISOR_AGY_GEMINI_DIR: `${side.base}/account`, MINE: "yes" },
  unsetEnv: ["HIDDEN"]
})
const openWith = (side, ...more) =>
  side.ask(side.agents.createAgentSession("antigravity", side.folder, side.sink, ...more))

same("opens a chat for another account", {}, async (side) => [
  await openWith(side, account(side)),
  await say(side, "hi"),
  await openWith(side, account(side), gateway)
])

const ownFiles = {
  "home/.gemini/config/mcp_config.json": '{"mcpServers":{"fs":{"command":"npx"}}}',
  "home/.gemini/config/skills/tidy/SKILL.md": "Tidy",
  "home/.gemini/GEMINI.md": "Rules",
  "home/.gemini/.hidden": ""
}
same("offers Codevisor's tools", { files: ownFiles, showsProfile: true }, async (side) => [
  await openWith(side, undefined, gateway),
  await openWith(side, undefined, gateway)
])
same("offers tools without settings of its own", { showsProfile: true }, (side) =>
  openWith(side, undefined, gateway)
)
same(
  "offers tools next to broken settings",
  { files: { "home/.gemini/config/mcp_config.json": "{broken" }, showsProfile: true },
  (side) => openWith(side, undefined, gateway)
)

void play("Antigravity chats")

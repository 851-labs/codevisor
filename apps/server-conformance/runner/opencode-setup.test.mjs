import {
  base,
  event,
  given,
  says,
  session,
  turn,
  untilEnded,
  untilSaid
} from "./opencode-scripts.mjs"
import { scenariosFor, sleepAWhile } from "./scenarios.mjs"

const { same, open, say, conversation, play } = scenariosFor("opencode", base, "ses_1")

const pick = (side, option, value) => side.ask(side.agents.setConfigOption("ses_1", option, value))
const mode = (side, value) => side.ask(side.agents.setMode("ses_1", value))

conversation("changes the model, effort and mode", {}, async (side) => [
  await pick(side, "effort", "x-high"),
  await pick(side, "model", "openai/gpt-6"),
  await pick(side, "model", "anthropic/opus"),
  await pick(side, "effort", "default"),
  await pick(side, "model", "openai/gpt-6/low"),
  await pick(side, "model", "anthropic/haiku"),
  await pick(side, "effort", "max"),
  await pick(side, "mode", "plan"),
  await mode(side, "build"),
  await say(side, "hello")
])

conversation("explains choices it doesn't know", {}, async (side) => [
  await pick(side, "model", "nobody/nothing"),
  await pick(side, "effort", "extreme"),
  await pick(side, "mode", "party"),
  await pick(side, "colour", "red"),
  await mode(side, "party"),
  await pick(side, "model", "anthropic/opus")
])

const newModel = { providerID: "acme", id: "fresh", name: "Fresh" }
const usualModel = { providerID: "openai", id: "gpt-6", name: "GPT-6" }

conversation(
  "looks again for a model that was added later",
  {
    responses: {
      "GET /api/model": [
        { body: { data: [usualModel] } },
        { body: { data: [usualModel, newModel] } }
      ]
    }
  },
  async (side) => [await pick(side, "model", "acme/fresh"), await pick(side, "mode", "plan")]
)

conversation(
  "reports a change OpenCode refuses",
  { responses: { [`POST ${session}/model`]: [{}, { status: 400, body: { message: "Not now" } }] } },
  async (side) => [await pick(side, "effort", "low"), await say(side, "hello")]
)

conversation(
  "follows choices made elsewhere",
  {
    turns: {
      "": turn(
        event("session.model.selected", { model: { providerID: "anthropic", id: "opus" } }),
        event("session.model.selected", { model: { providerID: "anthropic", id: "opus" } }),
        event("session.model.selected", { model: "odd" }),
        event("session.agent.selected", { agent: "plan" }),
        event("session.agent.selected", { agent: 3 }),
        event("session.agent.selected", { agent: "build" }, { session: "ses_other" })
      )
    }
  },
  (side) => say(side, "hello")
)

const inspect = (side, options) =>
  side.ask(side.agents.inspectHarness("opencode", side.folder, undefined, options))

same("inspects OpenCode", {}, async (side) => [
  await inspect(side),
  side.agents.loadedAgentSessions()
])

same("inspects with choices", {}, (side) =>
  inspect(side, { model: "anthropic/opus", effort: "max", mode: "plan", colour: "red" })
)

const bare = {
  "no models": { models: [] },
  "a slow start": {
    responses: { "GET /api/plugin": [{ body: { data: [] } }, { body: {} }, {}] }
  },
  "no skills": { responses: { "GET /api/skill": { status: 404, body: "gone" } } },
  "no agents list": {
    responses: { "GET /api/agent": { status: 500, body: { message: "Broken" } } }
  },
  "a busy start": {
    responses: { "GET /api/info": [{ status: 503 }, { status: 503 }, {}] }
  },
  "a broken start": {
    responses: { "GET /api/info": { status: 500, body: { message: "Broken" } } }
  },
  "no session id": { session: { id: 3 } },
  "a refused session": {
    responses: { "POST /api/session": { status: 400, body: { message: "Bad folder" } } }
  },
  "a refused event stream": { events: { status: 500 } },
  "an odd event stream": { events: { body: 'data: {"type":"hello","data":{}}\n\n' } },
  "an empty event stream": { events: {} },
  "a crash": { dies: "It fell over\n" },
  "a quiet crash": { dies: "" },
  "an odd greeting": { greeting: "Welcome" },
  "a greeting without an address": { greeting: "{}" }
}

for (const [name, script] of Object.entries(bare)) {
  same(`opens a chat with ${name}`, script, async (side) => {
    const opened = await open(side)
    if (!("value" in opened)) return [opened, undefined]
    return [opened, await say(side, "hello")]
  })
}

const streams = {
  "a stream that ends": [given, says("Working"), { hangUp: true }],
  "a server that dies": [given, says("Working"), { exit: 1 }]
}

for (const [name, moves] of Object.entries(streams)) {
  conversation(`stops at ${name}`, { turns: { "": moves } }, async (side) => {
    const said = await say(side, "hello")
    return [
      { stopped: "failure" in said },
      "failure" in (await say(side, "again")),
      await side.ask(side.agents.steer("ses_1", { text: "hm" }))
    ]
  })
}

conversation(
  "reads events however they are cut",
  {
    turns: {
      "": [
        given,
        { stream: ': a comment\nevent: message\ndata:{"type":"session.text.delta",\r\nda' },
        { wait: 30 },
        { stream: 'ta: "data":{"sessionID":"ses_1","delta":"cut 💡"}}\r\n\r\n' },
        { stream: "data: {broken\n\ndata: 3\n\n\n\n" },
        ...base.turns[""].slice(1)
      ]
    }
  },
  (side) => say(side, "hello")
)

conversation("closes a working chat", { turns: { "": [given, says("Working")] } }, async (side) => {
  const said = say(side, "hello")
  await untilSaid(side, "Working")
  return [await side.ask(side.agents.closeAgentSession("ses_1")), await said]
})

conversation("closes a quiet chat", {}, async (side) => {
  const said = await say(side, "hello")
  await untilEnded(side)
  return [said, await side.ask(side.agents.closeAgentSession("ses_1"))]
})

const saved = (id, more = {}) => ({
  id,
  location: { directory: "$here" },
  time: { updated: 1_760_000_000_000 },
  ...more
})
const pages = [
  {
    body: {
      data: [saved("a", { title: "One" }), saved("b", { time: {} }), { id: "c" }, saved(3)],
      cursor: { next: "p 2" }
    }
  },
  { body: { data: [saved("d")], cursor: { next: "p 2" } } }
]
const listed = (body) => ({ responses: { "GET /api/session": body } })
const list = (side, options) =>
  side.ask(side.agents.listAgentSessions("opencode", undefined, options))

same("lists saved chats", listed(pages), (side) => list(side))
same("lists the latest saved chats", listed(pages), (side) => list(side, { limit: 2 }))
same("lists nothing when it can't", listed({ status: 500 }), (side) => list(side, { limit: 500 }))

same("shares one server between chats", {}, async (side) => {
  const opened = await open(side)
  const again = await side.ask(side.agents.createAgentSession("opencode", side.folder, side.sink))
  await sleepAWhile()
  return [opened, again, await list(side)]
})

void play("Setting OpenCode up")

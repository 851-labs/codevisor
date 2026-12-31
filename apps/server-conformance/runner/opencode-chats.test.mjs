import {
  base,
  ended,
  event,
  given,
  says,
  session,
  steered,
  stepEnded,
  turn,
  until,
  untilEnded,
  untilHeard,
  untilSaid
} from "./opencode-scripts.mjs"
import { gateway, scenariosFor, sleepAWhile } from "./scenarios.mjs"

const { same, open, say, conversation, play } = scenariosFor("opencode", base, "ses_1")

const account = { id: "work", profileKind: "managed", env: { MINE: "yes" }, unsetEnv: ["HIDDEN"] }

same("starts a chat with an account and a tool gateway", {}, async (side) => [
  await side.ask(
    side.agents.createAgentSession("opencode", side.folder, side.sink, account, gateway)
  ),
  await say(side, "hello"),
  side.agents.loadedAgentSessions()
])

const load = (side, id = "ses_1") =>
  side.ask(side.agents.loadAgentSession("opencode", id, side.folder, side.sink))

const chosen = {
  session: { model: { providerID: "anthropic", id: "opus", variant: "max" }, agent: "plan" }
}

same("loads a chat with its own model and mode", chosen, async (side) => [
  await load(side),
  await load(side),
  await say(side, "hello")
])

same(
  "won't load a chat from another folder",
  { session: { location: { directory: "/elsewhere" } } },
  load
)

same(
  "can't load a chat OpenCode no longer has",
  { responses: { [`GET ${session}`]: { status: 404, body: { message: "Session not found" } } } },
  load
)

conversation(
  "reports the steps of an answer",
  {
    turns: {
      "": turn(
        event("session.retry.scheduled", {
          attempt: 2,
          at: 1_760_000_000_000,
          error: { type: "provider.overloaded", message: "Busy" }
        }),
        event("session.reasoning.delta", { assistantMessageID: "msg_a", ordinal: 1, delta: "Hmm" }),
        event("session.reasoning.delta", { assistantMessageID: "msg_a", delta: "" }),
        event("session.renamed", { title: "A better name" }),
        event("session.heard.of.nothing", { id: "odd" }),
        says("One "),
        says("two"),
        event("session.text.delta", {}),
        event("session.renamed", { title: "Somebody else" }, { session: "ses_other" }),
        says("not ours", "msg_z", { session: "ses_other" })
      )
    }
  },
  (side) => say(side, "hello")
)

conversation(
  "only listens once its message is delivered",
  { turns: { "": [says("early"), ended(), given, says("late"), stepEnded(), ended()] } },
  (side) => say(side, "hello")
)

const failing = (type, more = {}) => [
  given,
  says("Trying"),
  event("session.step.failed", { error: { type, ...more } }),
  ended("failed", { error: { type: "unknown", message: "The step failed" } })
]

const failures = {
  "signed out": failing("provider.auth", { message: "No key", status: 401 }),
  forbidden: failing("provider.auth", { message: "Not for you", status: 403 }),
  "out of quota": failing("provider.quota", {
    message: "The usage limit has been reached. Try again in 2 hours."
  }),
  overloaded: failing("provider.overloaded", { message: "Busy", status: 529 }),
  wordless: failing("provider.unknown"),
  aborted: failing("aborted", { message: "Stopped" }),
  filtered: failing("provider.content-filter", { message: "No" }),
  "failed run": [given, ended("failed", { error: { type: "unknown", message: "Lost" } })],
  "failed quietly": [given, ended("failed")],
  "too long": [given, stepEnded({ finish: "length" }), ended()],
  "filtered finish": [given, stepEnded({ finish: "content-filter" }), ended()],
  interrupted: [given, says("Working"), ended("interrupted")],
  "recovered step": [
    given,
    event("session.step.failed", { error: { type: "provider.overloaded", message: "Busy" } }),
    event("session.step.started"),
    stepEnded(),
    ended()
  ]
}

for (const [name, moves] of Object.entries(failures)) {
  conversation(`ends a turn that is ${name}`, { turns: { "": moves } }, async (side) => [
    await say(side, "hello"),
    await say(side, "again")
  ])
}

const refusing = (path, status, body) => ({
  responses: { [`POST ${session}${path}`]: { status, body } }
})

same(
  "reports a message OpenCode refuses",
  refusing("/prompt", 500, { message: "Out of disk" }),
  async (side) => [await open(side), await say(side, "hello"), await say(side, "again")]
)

same("reports a refusal without a message", refusing("/prompt", 502, " "), async (side) => [
  await open(side),
  await say(side, "hello")
])

const attachments = (side) => ({
  attachments: [
    { id: "a", name: "notes.txt", path: `${side.folder}/notes.txt`, mimeType: "text/plain" },
    { id: "b", name: "gone.txt", path: `${side.folder}/gone.txt`, mimeType: "text/plain" }
  ]
})

conversation("sends attachments", { files: { "project/notes.txt": "one\n" } }, async (side) => [
  await say(side, "look", attachments(side)),
  await say(side, "", attachments(side))
])

const skills = {
  skills: [
    { id: "tidy", description: "Tidies up", path: "$here/.opencode/skills/tidy/SKILL.md" },
    { id: "brew", path: "/home/me/skills/brew/SKILL.md" },
    { id: "built", path: "/builtin/built" },
    { description: "No name" }
  ],
  turns: {
    "": base.turns[""],
    "/review": [says("Reviewing"), stepEnded(), ended()],
    "/compact": base.turns[""]
  }
}

conversation("runs commands, skills and compaction", skills, async (side) => [
  await say(side, "/review the last commit"),
  await say(side, "/tidy  the kitchen "),
  await say(side, "/compact"),
  await say(side, "/unknown thing"),
  await say(side, "/")
])

conversation(
  "runs its own compact command when it has one",
  { commands: [{ name: "compact" }, {}], turns: { "/compact": [ended()] } },
  (side) => say(side, "/compact")
)

const steering = (steers, wakes, ...rest) => ({
  turns: { "": [given, says("Working"), until("steer"), ...rest] },
  steers,
  wakes
})

conversation(
  "takes a message while it works",
  steering({ "": [] }, {}, steered, says("Steered"), stepEnded(), ended()),
  async (side) => {
    const said = say(side, "hello")
    await untilSaid(side, "Working")
    return [await side.ask(side.agents.steer("ses_1", { text: "also this" })), await said]
  }
)

conversation(
  "wakes OpenCode for a message it finished without reading",
  steering(
    {},
    { "also this": [steered, says("Woken"), stepEnded(), ended()] },
    stepEnded(),
    ended()
  ),
  async (side) => {
    const said = say(side, "hello")
    await untilSaid(side, "Working")
    return [await side.ask(side.agents.steer("ses_1", { text: "also this" })), await said]
  }
)

const refusesTheSecond = {
  responses: {
    [`POST ${session}/prompt`]: [{}, { status: 409, body: { message: "Too late" } }, {}]
  },
  turns: {
    "": [
      given,
      says("Working"),
      until("prompt"),
      until("prompt"),
      { wait: 100 },
      stepEnded(),
      ended()
    ]
  }
}

conversation("keeps going when a message can't be added", refusesTheSecond, async (side) => {
  const said = say(side, "hello")
  await untilSaid(side, "Working")
  return [await side.ask(side.agents.steer("ses_1", { text: "also this" })), await said]
})

const refusesTheWake = {
  responses: {
    [`POST ${session}/prompt`]: [{}, {}, { status: 409, body: { message: "Too late" } }]
  },
  turns: { "": [given, says("Working"), until("steer"), stepEnded(), ended()] }
}

conversation("finishes when OpenCode can't be woken", refusesTheWake, async (side) => {
  const said = say(side, "hello")
  await untilSaid(side, "Working")
  return [await side.ask(side.agents.steer("ses_1", { text: "also this" })), await said]
})

conversation("doesn't take a message when idle", {}, async (side) => [
  await say(side, "hello"),
  await side.ask(side.agents.steer("ses_1", { text: "anyone?" }))
])

const cancel = (side) => side.ask(side.agents.cancel("ses_1"))
const interrupted = (moves) => ({
  responses: {
    [`POST ${session}/interrupt`]: { body: { interrupted: moves !== undefined }, after: moves }
  }
})

const openTool = event("session.tool.input.started", { id: "call_1", name: "shell" })

conversation(
  "stops a running turn",
  {
    ...interrupted([ended("interrupted")]),
    turns: { "": [given, says("Working"), openTool], again: base.turns[""] }
  },
  async (side) => {
    const said = say(side, "hello")
    await untilSaid(side, "Working")
    await sleepAWhile()
    return [await cancel(side), await said, await say(side, "again")]
  }
)

conversation(
  "takes back messages it hasn't read when it stops",
  { ...interrupted([ended("interrupted")]), turns: { "": [given, says("Working")] } },
  async (side) => {
    const said = say(side, "hello")
    await untilSaid(side, "Working")
    const added = await side.ask(side.agents.steer("ses_1", { text: "also this" }))
    return [added, await cancel(side), await said]
  }
)

conversation(
  "stops a turn that never started",
  { ...interrupted(), turns: { "": [] } },
  async (side) => {
    const said = say(side, "hello")
    await untilHeard(side, `POST ${session}/prompt`)
    await sleepAWhile()
    return [await cancel(side), await said]
  }
)

conversation(
  "stops while OpenCode is being woken",
  { ...interrupted(), ...steering({}, { "also this": [] }, stepEnded(), ended()) },
  async (side) => {
    const said = say(side, "hello")
    await untilSaid(side, "Working")
    const added = await side.ask(side.agents.steer("ses_1", { text: "also this" }))
    await untilHeard(side, `POST ${session}/prompt`, 3)
    await sleepAWhile()
    return [added, await cancel(side), await said]
  }
)

conversation("stops when nothing runs", interrupted(), async (side) => {
  const stopped = await cancel(side)
  await untilEnded(side)
  return stopped
})

conversation(
  "won't run two turns at once",
  { turns: { "": [given, says("Working"), { wait: 400 }, stepEnded(), ended()] } },
  async (side) => {
    const said = say(side, "hello")
    await untilSaid(side, "Working")
    return [await say(side, "me too"), await said]
  }
)

void play("OpenCode chats")

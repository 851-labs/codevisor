import {
  base,
  ended,
  event,
  given,
  says,
  session,
  stepEnded,
  until,
  untilHeard
} from "./opencode-scripts.mjs"
import { isQuestion, questionId, scenariosFor } from "./scenarios.mjs"

const planning = { ...base, session: { agent: "plan" } }
const { say, conversation, play } = scenariosFor("opencode", planning, "ses_1")

const asks = (more = {}, place) =>
  event("permission.asked", { id: "per_1", action: "bash", message: "Run it?", ...more }, place)
const input = (id, name, args, place) => [
  event("session.tool.input.started", { id, name }, place),
  event("session.tool.called", { id, input: args }, place)
]
const source = (id) => ({ source: { id } })
const waiting = (...moves) => [given, ...moves, until("reply"), says("Fine"), stepEnded(), ended()]

const questioned = (side, count = 1) => side.untilEvent("a question", isQuestion, count)
const answer = (side, value, at = 0) =>
  side.ask(side.agents.answerQuestion("ses_1", questionId(side, at), value))
const answered = (label) => ({ outcome: "answered", answers: { permission: { answers: [label] } } })

const replying = (moves, act) => [
  { turns: { "": moves } },
  async (side) => {
    const said = say(side, "go")
    await questioned(side)
    return [await act(side), await said]
  }
]

for (const label of ["Allow once", "Always allow", "Reject", "Something else"]) {
  conversation(
    `passes on "${label}"`,
    ...replying(waiting(...input("t1", "shell", { command: "ls" }), asks(source("t1"))), (side) =>
      answer(side, answered(label))
    )
  )
}

conversation(
  "rejects when the question is dismissed",
  ...replying(waiting(asks()), (side) => answer(side, { outcome: "cancelled" }))
)

const reply = (text) => (side) =>
  side.ask(side.agents.replyToQuestion("ses_1", questionId(side), { text }))

conversation("rejects with what the user wrote", ...replying(waiting(asks()), reply("Use trash")))
conversation("rejects when the reply has no words", ...replying(waiting(asks()), reply("  ")))

conversation(
  "doesn't know other questions",
  ...replying(waiting(asks()), async (side) => [
    await side.ask(side.agents.answerQuestion("ses_1", "other", answered("Reject"))),
    await side.ask(side.agents.replyToQuestion("ses_1", "other", { text: "hm" })),
    await answer(side, answered("Allow once")),
    await answer(side, answered("Allow once"))
  ])
)

conversation(
  "takes a question back when OpenCode settles it",
  {
    turns: {
      "": [
        given,
        asks(),
        asks({ id: "per_2" }),
        event("permission.replied", { requestID: "per_1" }),
        event("permission.replied", { requestID: "per_9" }),
        until("reply"),
        stepEnded(),
        ended()
      ]
    }
  },
  async (side) => {
    const said = say(side, "go")
    await questioned(side, 2)
    return [await answer(side, answered("Allow once"), 1), await said]
  }
)

conversation(
  "drops its questions when it stops",
  {
    turns: { "": [given, asks()] },
    responses: {
      [`POST ${session}/interrupt`]: { body: { interrupted: true }, after: [ended("interrupted")] }
    }
  },
  async (side) => {
    const said = say(side, "go")
    await questioned(side)
    return [await side.ask(side.agents.cancel("ses_1")), await said]
  }
)

const titles = [
  ["webfetch", { url: "https://example.com" }],
  ["websearch", { query: "blood" }],
  ["grep", { pattern: "x" }],
  ["edit", { path: "a.txt" }],
  ["apply_patch", { filePath: "b.txt" }],
  ["external_directory", { parentDir: "/up" }],
  ["external_directory", { description: "Look", command: "ls" }],
  ["bash", { cmd: "pwd" }],
  ["mystery", { path: "c" }],
  ["read", {}]
]

const child = { session: "ses_child" }

conversation(
  "words its questions after the tool",
  {
    turns: {
      "": [
        given,
        ...titles.flatMap(([name, args], at) => [
          ...input(`t${at}`, name, args),
          asks({ id: `per_${at}`, ...source(`t${at}`) })
        ]),
        asks({ id: "bare", action: undefined, message: undefined }),
        asks({ id: "described", message: "", metadata: { command: "rm" } }),
        event("session.created", { parentID: "ses_1", title: "Helper" }, child),
        asks({ id: "child" }, child),
        asks({ id: "child-bare", message: undefined }, child),
        asks({ id: "stranger" }, { session: "ses_other" }),
        stepEnded(),
        ended()
      ]
    }
  },
  async (side) => {
    const said = await say(side, "go")
    await questioned(side, titles.length + 4)
    return said
  }
)

const buildMode = { session: { agent: "build" } }

conversation(
  "allows everything outside plan mode",
  {
    ...buildMode,
    turns: {
      "": waiting(
        event("session.created", { parentID: "ses_1", title: "Helper" }, child),
        asks({ id: "per 1" }),
        until("reply"),
        asks({ id: "per_2" }, child)
      )
    }
  },
  (side) => say(side, "go")
)

conversation(
  "declines forms",
  {
    turns: {
      "": [
        given,
        event(
          "form.created",
          { form: { id: "form/1", sessionID: "ses_1" } },
          { session: undefined }
        ),
        until("form%2F1"),
        event("form.created", { form: {} }),
        until("undefined"),
        stepEnded(),
        ended()
      ]
    }
  },
  async (side) => {
    const said = await say(side, "go")
    await untilHeard(side, "DELETE /api/session/ses_1/form/form%2F1")
    return said
  }
)

void play("OpenCode questions")

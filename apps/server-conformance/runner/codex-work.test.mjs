import * as scripts from "./codex-scripts.mjs"
import { base, completedItem, done, notify } from "./codex-scripts.mjs"
import { scenariosFor } from "./scenarios.mjs"

const { say, conversation, play } = scenariosFor("codex", base, "thread-1")

conversation(
  "sends what happened before the answer",
  { turns: { work: scripts.everyItem } },
  async (side) => {
    const before = side.wire.length
    const said = await say(side, "work")
    const answeredAt = side.wire.indexOf("response", before)
    const isLate = side.wire.slice(answeredAt).includes("event")
    return { said, isLate }
  }
)

conversation("shows every kind of work", { turns: { work: scripts.everyItem } }, async (side) => [
  await say(side, "work"),
  await side.ask(side.agents.readSessionContext("thread-1"))
])

conversation("shows sub-agents", { turns: { team: scripts.subAgents } }, (side) =>
  say(side, "team")
)

conversation("shows goals", { turns: { goal: scripts.goals } }, (side) => say(side, "goal"))

conversation("sends attachments and skills", {}, (side) =>
  say(side, "use $review. and $missing and $deploy", {
    attachments: [
      { name: "a.png", mimeType: "image/png", kind: "image", sizeBytes: 1, path: "/x/a.png" },
      { name: "b.txt", mimeType: "text/plain", kind: "file", sizeBytes: 1, path: "/x/b.txt" }
    ]
  })
)

conversation("changes the model, effort, speed and mode", {}, async (side) => {
  const { agents } = side
  const set = (id, value) => side.ask(agents.setConfigOption("thread-1", id, value))
  const outcomes = [
    await set("effort", "xhigh"),
    await set("speed", "fast"),
    await say(side, "one")
  ]
  outcomes.push(await set("model", "gpt-b"), await set("model", "gone"), await set("colour", "red"))
  outcomes.push(await side.ask(agents.setMode("thread-1", "plan")), await say(side, "two"))
  outcomes.push(await side.ask(agents.setMode("thread-1", "agent")), await say(side, "three"))
  outcomes.push(await side.ask(agents.setMode("thread-1", "nonsense")))
  return outcomes
})

const failing = (error, more = []) => [...more, done({ status: "failed", error })]
const failures = {
  limit: failing(
    { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded" },
    [
      notify("account/rateLimits/updated", {
        rateLimits: {
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_900_000_000 }
        }
      })
    ]
  ),
  busy: failing({
    message: "slow down",
    codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } }
  }),
  odd: failing({ message: "Something odd happened" }),
  refused: failing({
    message:
      "Invalid prompt: your prompt was flagged as potentially violating our usage policy. Please try again with a different prompt.",
    codexErrorInfo: "other"
  }),
  retry: [
    notify("error", {
      willRetry: true,
      error: { message: "stream disconnected", codexErrorInfo: "serverOverloaded" }
    }),
    done()
  ],
  reported: [notify("error", { error: { message: "boom" } }), done()],
  signedOut: [
    notify("error", { error: { message: "nope", codexErrorInfo: "unauthorized" } }),
    { wait: 50 },
    done({ status: "interrupted" })
  ],
  summaries: failing({
    message: "Your organization must be verified to generate reasoning summaries"
  })
}

conversation("explains failed turns", { turns: { ...failures, "": [done()] } }, async (side) => {
  const outcomes = []
  for (const name of [...Object.keys(failures), "after"]) outcomes.push(await say(side, name))
  return outcomes
})

conversation(
  "notices a signed-out account",
  {
    turns: { odd: failures.odd },
    responses: { "account/read": { result: { account: null, requiresOpenaiAuth: true } } }
  },
  (side) => say(side, "odd")
)

conversation(
  "reports a turn that can't start",
  { turnFailures: { no: { code: -32600, message: "bad input" } } },
  async (side) => [await say(side, "no"), await say(side, "yes")]
)

const crash = [{ stderr: "\u001b[31merror\u001b[0m: disk full at /Users/me/x\n" }, { exit: 3 }]
conversation("explains a crash", { turns: { crash } }, async (side) => {
  const said = await say(side, "crash")
  await side.untilEvent("the error", ({ kind }) => kind === "session.error")
  return said
})

conversation(
  "compacts the conversation",
  {
    responses: {
      "thread/compact/start": {
        after: [notify("turn/started", { turn: { id: "k" } }), done({ id: "k" })]
      }
    }
  },
  (side) => say(side, "/compact")
)

conversation(
  "sets and clears a goal",
  {
    responses: {
      "thread/goal/set": {
        result: { goal: { objective: "Win", status: "paused", tokenBudget: 7, createdAt: 5 } }
      }
    }
  },
  async (side) => [
    await side.ask(side.agents.setGoal("thread-1", { objective: "Win", tokenBudget: null })),
    await side.ask(side.agents.clearGoal("thread-1"))
  ]
)

const titled = [
  completedItem({ type: "agentMessage", id: "t", text: "ignored" }),
  {
    notify: "item/completed",
    params: {
      threadId: "title-thread",
      item: { type: "agentMessage", text: '{"title":" Fix  the build "}' }
    }
  },
  {
    notify: "turn/completed",
    params: { threadId: "title-thread", turn: { id: "$turn", status: "completed" } }
  }
]
conversation("names a new chat", { title: titled }, async (side) => {
  const said = await say(side, "  please fix the build  ")
  await side.untilAsked("thread/unsubscribe")
  return said
})

conversation(
  "uses the name Codex gives",
  {
    threadName: "From Codex",
    turns: { "": [notify("thread/name/updated", { threadName: " Renamed " }), done()] }
  },
  (side) => say(side, "hi")
)

conversation(
  "refreshes skills",
  {
    turns: { "": [notify("skills/changed"), done()] }
  },
  async (side) => {
    const said = await say(side, "hi")
    await side.untilAsked("skills/list", 2)
    return said
  }
)

void play("Codex at work")

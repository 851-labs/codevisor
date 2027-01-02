import assert from "node:assert/strict"

import { began, idle, init, result, state, text } from "./claude-scripts.mjs"
import { isQuestion, questionId, scenariosFor } from "./scenarios.mjs"

const { conversation, say, play } = scenariosFor("claude-code", {})

const asks = (tool, input, more = {}) => ({
  turns: {
    "": [
      init(),
      state("running"),
      began(),
      text("One moment"),
      {
        ask: { subtype: "can_use_tool", tool_name: tool, input, tool_use_id: "t1", ...more },
        id: "ask-1"
      },
      { until: "answer" },
      result(),
      ...idle
    ]
  }
})

const choices = {
  questions: [
    {
      question: "Which color?",
      header: "Color",
      multiSelect: true,
      options: [{ label: "Red", description: "Warm" }, { label: "Blue" }, { odd: true }]
    },
    { question: "Which size?", header: "Size", multiSelect: false, options: [{ label: "Big" }] },
    { header: "Nothing" }
  ]
}

const answering = (respond, mode) => async (side) => {
  if (mode !== undefined) await side.ask(side.agents.setMode(side.session, mode))
  const answered = say(side, "Go")
  await side.untilEvent("the question", isQuestion)
  const responded = await respond(side, questionId(side))
  return [responded, await answered]
}
const answer = (reply) => (side, id) =>
  side.ask(side.agents.answerQuestion(side.session, id, reply))
const reply = (words) => (side, id) =>
  side.ask(side.agents.replyToQuestion(side.session, id, { text: words }))

const answers = {
  "with choices": answer({
    outcome: "answered",
    answers: {
      question_0: { answers: ["Red", "Blue"], note: "both" },
      question_1: { answers: ["Big"] }
    }
  }),
  "with a note": answer({
    outcome: "answered",
    answers: { question_0: { answers: [], note: " green " } }
  }),
  "by dismissing it": answer({ outcome: "cancelled" }),
  "with a message": reply("Never mind"),
  "with an empty message": reply(" "),
  twice: async (side, id) => [
    await answer({ outcome: "cancelled" })(side, id),
    await answer({ outcome: "cancelled" })(side, id),
    await reply("Late")(side, id)
  ]
}

for (const [name, respond] of Object.entries(answers)) {
  conversation(`answers a question ${name}`, asks("AskUserQuestion", choices), answering(respond))
}

conversation(
  "skips a question without questions",
  asks("AskUserQuestion", { questions: [] }),
  async (side) => [await say(side, "Go")]
)

const plan = { plan: "# The plan\n\n1. Do it" }
const planAnswer = (label, note) =>
  answer({
    outcome: "answered",
    answers: { exit_plan_mode: { answers: [label], ...(note === undefined ? {} : { note }) } }
  })

const planReplies = {
  "by building it": planAnswer("Implement plan"),
  "by planning on": planAnswer("Keep planning", "Smaller steps"),
  "by dismissing it": answer({ outcome: "cancelled" }),
  "with a message": reply("Shorter please"),
  "with an empty message": reply("")
}

for (const [name, respond] of Object.entries(planReplies)) {
  conversation(`answers a plan ${name}`, asks("ExitPlanMode", plan), answering(respond, "plan"))
}

const permission = (label) =>
  answer({ outcome: "answered", answers: { approval: { answers: [label] } } })

const command = { command: "rm x", description: "Remove x" }

for (const [name, respond] of Object.entries({
  "by allowing it": permission("Allow"),
  "by denying it": permission("Deny"),
  "by dismissing it": answer({ outcome: "cancelled" }),
  "with a message": reply("Use trash")
})) {
  conversation(`answers a permission ${name}`, asks("Bash", command), answering(respond, "default"))
}

const wishes = {
  "Wants to run rm x": ["Bash", command],
  "Wants to run cd build…": ["Bash", { command: "cd build\nrm -r ." }],
  "Wants to write a.ts": ["Write", { file_path: "src/a.ts", content: "" }],
  "Wants to fetch https://example.com": ["WebFetch", { url: "https://example.com" }],
  "Wants to start an agent: Look around": ["Agent", { description: "Look around" }],
  "Wants to use mcp__mail__send": ["mcp__mail__send", { to: "someone" }]
}

for (const [wish, [tool, input]] of Object.entries(wishes)) {
  conversation(`asks for a permission: ${wish}`, asks(tool, input), async (side) => {
    const answered = await answering(permission("Allow"), "default")(side)
    assert.equal(side.events.find(isQuestion).payload.message, wish)
    return answered
  })
}

conversation(
  "allows an escalated tool",
  asks("Bash", command, { decision_reason: "Outside the folder", agent_id: "a" }),
  async (side) => [await say(side, "Go")]
)

conversation("cancels with a question open", asks("AskUserQuestion", choices), async (side) => {
  const answered = say(side, "Go")
  await side.untilEvent("the question", isQuestion)
  const cancelled = await side.ask(side.agents.cancel(side.session))
  return [cancelled, await answered]
})

conversation(
  "answers other requests",
  {
    turns: {
      "": [
        init(),
        { ask: { subtype: "elicitation", mcp_server_name: "x", message: "Hi" }, id: "a" },
        { until: "answer" },
        { ask: { subtype: "request_user_dialog", kind: "x" }, id: "b" },
        { ask: { subtype: "dance" }, id: "c" },
        { until: "answer" },
        result()
      ]
    }
  },
  async (side) => [await say(side, "Go")]
)

void play("Claude asking")

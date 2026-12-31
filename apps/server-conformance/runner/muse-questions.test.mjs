import { base, begun, ends, says, tell, until } from "./muse-scripts.mjs"
import { isQuestion, questionId, scenariosFor } from "./scenarios.mjs"

const { say, conversation, play } = scenariosFor("muse-code", base, "muse-1")

const choices = [
  { choiceId: "yes", label: "Allow", decision: "approved" },
  { choiceId: "always", label: "Always", decision: "approvedForSession" },
  { choiceId: "no", label: "Deny", decision: "deniedOnce" },
  { choiceId: "stop", decision: "abort" },
  { label: "Nobody" }
]
const approval = (more = {}) => ({
  ask: "approval/request",
  params: {
    approvalId: "ap1",
    toolName: "bash",
    subject: { kind: "command", command: "rm -rf" },
    availableChoices: choices,
    currentRequirementId: { step: 1 },
    ...more
  }
})
const questions = [
  {
    id: "colour",
    header: "Colour",
    question: "Which colour?",
    options: [{ label: "Red", description: "Warm" }, { label: "Blue" }, {}]
  },
  {
    id: "extras",
    question: "Which extras?",
    options: [{ label: "A" }, { label: "B" }],
    selection: { mode: "multiple" }
  },
  { question: "No id" }
]
const input = (more = {}) => ({
  ask: "userInput/request",
  params: { userInputId: "in1", questions, autoResolutionMs: 60000, ...more }
})

const asked = (side, count = 1) => side.untilEvent("a question", isQuestion, count)
const answer = (side, value, at = 0) =>
  side.ask(side.agents.answerQuestion("muse-1", questionId(side, at), value))
const answered = (answers) => ({ outcome: "answered", answers })
const permission = (label) => answered({ permission: { answers: [label] } })
const dismissed = { outcome: "cancelled" }

const asking = (question, reply, act) => [
  { turns: { "": [begun, question, until(reply), { wait: 50 }, says("Fine"), ends()] } },
  async (side) => {
    const said = say(side, "go")
    await asked(side)
    return [await act(side), await said]
  }
]

for (const label of ["Allow", "Always", "Deny", "stop", "Something else"]) {
  conversation(
    `passes on "${label}"`,
    ...asking(approval(), "approval/decide", (side) => answer(side, permission(label)))
  )
}

conversation(
  "refuses when the question is dismissed",
  ...asking(approval(), "approval/decide", (side) => answer(side, dismissed))
)

for (const [name, availableChoices] of Object.entries({
  "refuses as well as it can": [
    { choiceId: "yes", decision: "approved" },
    { choiceId: "skip", decision: "skipped" }
  ]
})) {
  conversation(
    name,
    ...asking(
      approval({ availableChoices, subject: { path: "/a.txt" } }),
      "approval/decide",
      (side) => answer(side, dismissed)
    )
  )
}

conversation(
  "stops the turn when it can't refuse",
  ...asking(approval({ availableChoices: [choices[0]], subject: {} }), "turn/interrupt", (side) =>
    answer(side, dismissed)
  )
)

const reply = (text) => (side) =>
  side.ask(side.agents.replyToQuestion("muse-1", questionId(side), { text }))

conversation(
  "declines when the user writes something else",
  ...asking(approval(), "approval/decide", reply("Use trash"))
)

const answers = {
  "one and many": {
    colour: { answers: ["Red"], note: "Bright" },
    extras: { answers: ["A", "B"] }
  },
  "own words": { colour: { answers: ["Green"] }, extras: { answers: ["A", "C"] } },
  "several at once": { colour: { answers: ["Red", "Blue"] }, extras: { answers: [] } },
  nothing: {}
}

for (const [name, given] of Object.entries(answers)) {
  conversation(
    `answers questions with ${name}`,
    ...asking(input(), "userInput/answer", (side) => answer(side, answered(given)))
  )
}

conversation(
  "dismisses questions",
  ...asking(input({ autoResolutionMs: undefined }), "userInput/cancel", (side) =>
    answer(side, dismissed)
  )
)
conversation(
  "passes on what the user writes",
  ...asking(input(), "userInput/cancel", reply("Neither"))
)
conversation("notes a reply without words", ...asking(input(), "userInput/cancel", reply(" ")))

conversation(
  "asks again when Muse refuses the answer",
  {
    responses: { "approval/decide": [{ error: { code: 1, message: "Too soon" } }, {}] },
    turns: {
      "": [
        begun,
        approval(),
        until("approval/decide"),
        until("approval/decide"),
        { wait: 50 },
        ends()
      ]
    }
  },
  async (side) => {
    const said = say(side, "go")
    await asked(side)
    return [
      await answer(side, permission("Allow")),
      await answer(side, permission("Allow")),
      await answer(side, permission("Allow")),
      await said
    ]
  }
)

conversation(
  "drops questions that were settled elsewhere",
  {
    turns: {
      "": [
        begun,
        approval(),
        input(),
        approval({ toolName: "write_file", subject: {} }),
        tell("approval/resolved", { approvalId: "ap1" }),
        tell("userInput/settled", { userInputId: "in1" }),
        tell("userInput/settled", { userInputId: "in1" }),
        tell("approval/resolved"),
        { ask: "approval/request", params: {} },
        { ask: "odd/request", params: {} },
        input({ userInputId: "in2", questions: "odd" }),
        ends()
      ]
    }
  },
  (side) => say(side, "go")
)

void play("Muse questions")

import assert from "node:assert/strict"

import { base, completedItem, done, interruptible, approvals } from "./codex-scripts.mjs"
import { isQuestion, questionId, sleepAWhile, scenariosFor } from "./scenarios.mjs"

const { say, conversation, play } = scenariosFor("codex", base, "thread-1")

const approval = (label) => ({ outcome: "answered", answers: { approval: { answers: [label] } } })

conversation("asks before running things", { turns: { "": approvals } }, async (side) => {
  const answer = async (at, value) => {
    await side.untilEvent("a question", isQuestion, at + 1)
    return side.ask(side.agents.answerQuestion("thread-1", questionId(side, at), value))
  }
  const said = say(side, "go")
  const answered = [
    await answer(0, approval("Allow for session")),
    await answer(1, approval("Deny")),
    await answer(2, { outcome: "cancelled" }),
    await side.ask(side.agents.answerQuestion("thread-1", "gone", approval("Allow"))),
    await said
  ]
  const wishes = side.events.filter(isQuestion).map(({ payload }) => payload.message)
  assert.deepEqual(wishes, ["Wants to run rm -rf build", "Wants to edit a.ts", undefined])
  return answered
})

const inputs = [
  {
    ask: "item/tool/requestUserInput",
    params: {
      itemId: "ask-1",
      questions: [
        {
          id: "a",
          header: "Colour",
          question: "Which?",
          options: [{ label: "Red", description: "warm" }, { label: "Blue" }]
        },
        { id: "b", question: "Why?", isOther: false, isSecret: true }
      ]
    }
  },
  {
    ask: "item/tool/requestUserInput",
    params: { itemId: "ask-2", questions: [{ id: "c", question: "And?" }] }
  },
  {
    ask: "item/tool/requestUserInput",
    params: { itemId: "ask-3", autoResolutionMs: 60, questions: [{ id: "d", question: "Soon?" }] }
  },
  { ask: "item/tool/requestUserInput", params: { itemId: "ask-4", questions: [] } },
  {
    ask: "item/tool/requestUserInput",
    params: { itemId: "ask-5", questions: [{ id: "e", question: "Skip?" }] }
  },
  done()
]

conversation("asks for input", { turns: { "": inputs } }, async (side) => {
  const { agents } = side
  const said = say(side, "go")
  await side.untilEvent("the first question", isQuestion)
  const first = await side.ask(
    agents.answerQuestion("thread-1", "ask-1", {
      outcome: "answered",
      answers: { a: { answers: ["Red"], note: "deep" }, b: { answers: ["because"] } }
    })
  )
  await side.untilEvent("the second question", isQuestion, 2)
  const second = await side.ask(agents.replyToQuestion("thread-1", "ask-2", { text: "just do it" }))
  await side.untilEvent("the last question", isQuestion, 4)
  const last = await side.ask(agents.answerQuestion("thread-1", "ask-5", { outcome: "cancelled" }))
  return [first, second, last, await said]
})

const form = {
  serverName: "tracker",
  mode: "form",
  requestedSchema: {
    type: "object",
    properties: {
      size: {
        type: "string",
        title: "Size",
        oneOf: [
          { const: "s", title: "Small" },
          { const: "l", title: "Large" }
        ]
      },
      kind: { type: "string", enum: ["bug", "idea"], enumNames: ["Bug"] },
      tags: {
        type: "array",
        items: { anyOf: [{ const: "1", title: "One" }, { const: "2" }] },
        description: "Tags?"
      },
      urgent: { type: "boolean" },
      count: { type: "integer" },
      note: { type: "string", description: "Anything else?" },
      odd: "not a field"
    }
  }
}

conversation(
  "asks through an MCP form",
  {
    turns: {
      "": [
        { ask: "mcpServer/elicitation/request", params: form },
        { ask: "mcpServer/elicitation/request", params: { ...form, message: "Again" } },
        { ask: "mcpServer/elicitation/request", params: { ...form, mode: "url" } },
        done()
      ]
    }
  },
  async (side) => {
    const said = say(side, "go")
    await side.untilEvent("the form", isQuestion)
    const answers = {
      size: { answers: ["Large"] },
      kind: { answers: ["idea"] },
      tags: { answers: ["2", "One", "Nope"] },
      urgent: { answers: ["No"] },
      count: { answers: [], note: " 12.5 " },
      note: { answers: ["  "] }
    }
    const first = await side.ask(
      side.agents.answerQuestion("thread-1", questionId(side), { outcome: "answered", answers })
    )
    await side.untilEvent("the second form", isQuestion, 2)
    const second = await side.ask(
      side.agents.replyToQuestion("thread-1", questionId(side, 1), { text: "no thanks" })
    )
    return [first, second, await said]
  }
)

const asksLater = [
  completedItem({
    type: "agentMessage",
    id: "later-1",
    delivery: "async",
    questions: [
      { title: "Which\nbranch?", options: ["main", " ", "dev"] },
      { title: " " },
      { title: "When?" }
    ]
  }),
  done()
]
const branchId = JSON.stringify(["request_user_input_async", "later-1", 0])

conversation(
  "holds the turn open for a question it asked in passing",
  { turns: { later: asksLater, "": [done()] } },
  async (side) => {
    const said = say(side, "later")
    await side.untilEvent("the question", isQuestion)
    await sleepAWhile()
    const answered = await side.ask(
      side.agents.answerQuestion("thread-1", "later-1", {
        outcome: "answered",
        answers: { [branchId]: { answers: ["main"], note: "please" } }
      })
    )
    return [answered, await said]
  }
)

conversation(
  "dismisses a question asked in passing",
  { turns: { later: asksLater, "": [done()] } },
  async (side) => {
    const said = say(side, "later")
    await side.untilEvent("the question", isQuestion)
    await sleepAWhile()
    const answered = await side.ask(
      side.agents.answerQuestion("thread-1", "later-1", { outcome: "cancelled" })
    )
    return [answered, await said]
  }
)

conversation(
  "continues a held turn with a new message",
  { turns: { later: asksLater, "": [done()] } },
  async (side) => {
    const said = say(side, "later")
    await side.untilEvent("the question", isQuestion)
    await sleepAWhile()
    return [await side.ask(side.agents.steer("thread-1", { text: "never mind" })), await said]
  }
)

conversation(
  "drops open questions when the turn is stopped",
  { ...interruptible, turns: { "": [{ ...approvals[1], detached: true }] } },
  async (side) => {
    const said = say(side, "go")
    await side.untilEvent("the question", isQuestion)
    return [await side.ask(side.agents.cancel("thread-1")), await said]
  }
)

void play("Codex questions")

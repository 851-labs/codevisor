import {
  assistant,
  began,
  idle,
  init,
  prose,
  reply,
  result,
  state,
  stopped,
  stream,
  text,
  toolResult,
  toolUse
} from "./claude-scripts.mjs"
import { isEnd, isQuestion, scenariosFor, sleepAWhile } from "./scenarios.mjs"

const { conversation, say, play } = scenariosFor("claude-code", {})

const withText =
  (words) =>
  ({ payload }) =>
    payload?.sessionUpdate === "agent_message_chunk" && payload.content?.text === words
const steer = (side, words, id) => side.ask(side.agents.steer(side.session, { text: words }, id))
const callingTool = [
  began(),
  text("Working"),
  stream({
    type: "content_block_start",
    index: 1,
    content_block: { type: "tool_use", id: "t1", name: "Bash", input: {} }
  }),
  assistant([toolUse("t1", "Bash", { command: "sleep 9" })], { stop_reason: "tool_use" })
]
const finishing = [
  began("msg_2"),
  text("Done"),
  stopped(),
  assistant([prose("Done")], { id: "msg_2" }),
  result(),
  ...idle
]

conversation(
  "takes messages along at the next step",
  {
    turns: {
      Go: [init(), state("running"), ...callingTool, { until: "Without a name" }],
      "And this": [],
      "Without a name": [toolResult("t1", "ok"), ...finishing]
    }
  },
  async (side) => {
    const early = await steer(side, "Too early", "s0")
    const answered = say(side, "Go")
    await side.untilEvent("the text", withText("Working"))
    const taken = [await steer(side, "And this", "s1"), await steer(side, "Without a name")]
    return [early, taken, await answered, await steer(side, "Too late", "s2")]
  }
)

conversation(
  "starts a turn with a message that came too late",
  {
    turns: {
      Go: [init(), ...callingTool, { until: "And this" }, toolResult("t1", "ok"), result()],
      "And this": [{ wait: 100 }, ...finishing]
    }
  },
  async (side) => {
    const answered = say(side, "Go")
    await side.untilEvent("the text", withText("Working"))
    const taken = await steer(side, "And this", "s1")
    const ended = await answered
    await side.untilEvent("the second end", isEnd, 2)
    return [taken, ended]
  }
)

const interruptStep = (side) => side.ask(side.agents.interruptStep(side.session))
const withdraw = (side, id) => side.ask(side.agents.withdrawSteer(side.session, id))

conversation(
  "interrupts a step for a message",
  {
    turns: {
      Go: [init(), ...callingTool, { until: "interrupt" }],
      "Second one": [],
      "": []
    },
    responses: {
      interrupt: {
        after: [
          toolResult("t1", "Rejected", { is_error: true }),
          result({ subtype: "error_during_execution" }),
          ...finishing
        ]
      }
    }
  },
  async (side) => {
    const nothing = await interruptStep(side)
    const answered = say(side, "Go")
    await side.untilEvent("the text", withText("Working"))
    const without = await interruptStep(side)
    const taken = [await steer(side, "First one", "s1"), await steer(side, "Second one", "s2")]
    return [nothing, without, taken, await interruptStep(side), await answered]
  }
)

conversation(
  "keeps going when a message was already taken",
  {
    turns: {
      Go: [init(), ...callingTool, { until: "cancel_async_message" }, ...finishing],
      "": []
    },
    responses: { cancel_async_message: { response: { cancelled: false } } }
  },
  async (side) => {
    const answered = say(side, "Go")
    await side.untilEvent("the text", withText("Working"))
    const taken = await steer(side, "First one", "s1")
    return [taken, await interruptStep(side), await answered]
  }
)

conversation(
  "withdraws messages",
  {
    turns: { Go: [init(), ...callingTool, { until: "Last" }], Last: finishing, "": [] },
    responses: { cancel_async_message: [{ response: { cancelled: true } }, { error: "Gone" }] }
  },
  async (side) => {
    const answered = say(side, "Go")
    await side.untilEvent("the text", withText("Working"))
    await steer(side, "First one", "s1")
    await steer(side, "Second one", "s2")
    const withdrawn = [
      await withdraw(side, "s1"),
      await withdraw(side, "s1"),
      await withdraw(side, "s2")
    ]
    await steer(side, "Last")
    return [withdrawn, await answered]
  }
)

conversation(
  "keeps later messages for the next turn",
  {
    turns: {
      One: [init(), began(), text("Working"), { until: "Finish up" }, result()],
      "Finish up": [],
      "": reply()
    }
  },
  async (side) => {
    const first = say(side, "One")
    await side.untilEvent("the text", withText("Working"))
    const second = say(side, "Two")
    await sleepAWhile()
    const steered = await steer(side, "Finish up")
    return [await first, await second, steered]
  }
)

const running = [init(), state("running"), ...callingTool, { until: "interrupt" }]
const settling = {
  after: [
    toolResult("t1", "Rejected", { is_error: true }),
    result({ subtype: "error_during_execution" }),
    ...idle
  ]
}
const stopping = (stop) => async (side) => {
  const answered = say(side, "Go")
  await side.untilEvent("the text", withText("Working"))
  await steer(side, "And this", "s1")
  const halted = await stop(side)
  return [halted, await answered, await say(side, "Again"), side.agents.loadedAgentSessions()]
}
const cancel = (side) => side.ask(side.agents.cancel(side.session))
const pause = (side) => side.ask(side.agents.pauseForRestart(side.session))

const stops = {
  "that settles": { interrupt: settling },
  "that is refused": { interrupt: { error: "Not now" } },
  "that never answers": { interrupt: { silent: true } },
  "that says nothing more": {}
}
for (const [name, responses] of Object.entries(stops)) {
  conversation(
    `cancels a turn ${name}`,
    { turns: { Go: running, "And this": [], "": reply() }, responses },
    stopping(cancel)
  )
}

conversation(
  "pauses for a restart",
  {
    turns: {
      Go: [init(), state("running"), ...callingTool, { until: "end_session" }],
      "": []
    }
  },
  stopping(pause)
)

conversation(
  "pauses for a restart that is refused",
  {
    turns: { Go: [init(), ...callingTool], "": [] },
    responses: { end_session: { error: "Unknown request" } }
  },
  stopping(pause)
)

conversation(
  "pauses an older Claude",
  {
    version: "2.1.100 (Claude Code)",
    turns: { Go: running, "And this": [], "": reply() },
    responses: { interrupt: settling }
  },
  stopping(pause)
)

conversation("cancels and pauses when nothing runs", { turns: { "": reply() } }, async (side) => [
  await cancel(side),
  await say(side, "Go"),
  await cancel(side),
  await pause(side),
  await say(side, "Again")
])

conversation("closes in the middle of a turn", { turns: { "": running } }, async (side) => {
  const answered = say(side, "Go")
  await side.untilEvent("the text", withText("Working"))
  const later = say(side, "Later")
  await sleepAWhile()
  const closed = await side.ask(side.agents.closeAgentSession(side.session))
  return [closed, await answered, await later]
})

const setGoal = (side, change) => side.ask(side.agents.setGoal(side.session, change))
const clearGoal = (side) => side.ask(side.agents.clearGoal(side.session))
const goalTurns = (...ending) => ({
  turns: { "/goal Win": [init(), state("running"), began(), text("Working"), ...ending], "": [] }
})

for (const [name, ending] of Object.entries({
  reached: [{ wait: 200 }, stopped(), result(), ...idle],
  blocked: [{ wait: 200 }, result({ subtype: "error_max_budget_usd", errors: ["No budget"] })]
})) {
  conversation(`pursues a goal until it is ${name}`, goalTurns(...ending), async (side) => {
    const before = [await setGoal(side, { status: "paused" }), await clearGoal(side)]
    const set = await setGoal(side, { objective: "Win" })
    await side.untilEvent("the end", isEnd)
    return [before, set]
  })
}

conversation("changes a goal", { ...goalTurns({ until: "interrupt" }) }, async (side) => {
  const set = await setGoal(side, { objective: "Win" })
  await side.untilEvent("the text", withText("Working"))
  const changed = [
    await setGoal(side, { status: "paused" }),
    await setGoal(side, { status: "active" }),
    await setGoal(side, { status: "complete" }),
    await setGoal(side, { objective: "Win twice" })
  ]
  return [set, changed, await cancel(side), await clearGoal(side)]
})

conversation(
  "drops a question when it is cancelled during a goal",
  {
    turns: {
      "": [
        init(),
        began(),
        {
          ask: {
            subtype: "can_use_tool",
            tool_name: "AskUserQuestion",
            input: { questions: [{ question: "Which?", options: [] }] },
            tool_use_id: "t1"
          }
        },
        { until: "answer" }
      ]
    },
    responses: { interrupt: { after: [result({ subtype: "error_during_execution" })] } }
  },
  async (side) => {
    const set = await setGoal(side, { objective: "Ask" })
    await side.untilEvent("the question", isQuestion)
    return [set, await cancel(side)]
  }
)

void play("Steering and stopping Claude")

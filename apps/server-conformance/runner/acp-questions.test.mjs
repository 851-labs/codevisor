import { isQuestionDone, modes, permission, say, until } from "./acp-scripts.mjs"
import { isQuestion, questionId, scenariosFor } from "./scenarios.mjs"

const base = { turns: { "": [say("Hello"), { stop: "end_turn" }] } }
const { same, open, say: tell, conversation, play } = scenariosFor("goose", base, "session-1")

const done = { stop: "end_turn" }
const chosen = (label) => ({ outcome: "answered", answers: { permission: { answers: [label] } } })
const asking = (toolCall, more) => permission({ toolCallId: "call-1", ...toolCall }, more)
const planning = { ...modes, currentModeId: "plan" }
const plan = {
  kind: "switch_mode",
  title: "Leave plan mode?",
  content: [
    { type: "content", content: { type: "text", text: "# Plan" } },
    { type: "content", content: { type: "image", data: "AA==", mimeType: "image/png" } },
    { type: "content", content: { type: "text", text: "Do it\n" } }
  ]
}
const onlyRejects = { options: [{ optionId: "never", name: "Never", kind: "reject_always" }] }

conversation(
  "answers by itself when nobody needs to be asked",
  {
    turns: {
      "": [
        asking({ title: "Run ls" }),
        asking({ title: "spawn_agent: helper" }),
        asking({ title: "subagent_start" }, onlyRejects),
        asking(
          { title: "Always" },
          { options: [{ optionId: "all", name: "All", kind: "allow_always" }] }
        ),
        asking({ title: "Elsewhere" }, { sessionId: "other" }),
        done
      ]
    }
  },
  (side) => tell(side, "go")
)

conversation(
  "asks while planning",
  {
    session: { modes: planning },
    turns: {
      "": [
        asking({ title: "Run ls" }),
        asking({}),
        asking({ title: "Write" }),
        asking({ title: "Read" }),
        asking({ title: "spawn_agent" }),
        done
      ]
    }
  },
  async (side) => {
    const said = tell(side, "go")
    const answer = async (at, value) => {
      await side.untilEvent("a question", isQuestion, at + 1)
      return side.ask(side.agents.answerQuestion("session-1", questionId(side, at), value))
    }
    const steps = [
      await answer(0, chosen("Always")),
      await answer(1, chosen("Maybe")),
      await answer(2, { outcome: "cancelled" }),
      await side.ask(side.agents.answerQuestion("session-1", "gone", chosen("Allow")))
    ]
    await side.untilEvent("the last question", isQuestion, 4)
    const reply = await side.ask(
      side.agents.replyToQuestion("session-1", questionId(side, 3), { text: "do that instead" })
    )
    const late = await side.ask(
      side.agents.replyToQuestion("session-1", questionId(side, 3), { text: "again" })
    )
    return [...steps, reply, late, await said]
  }
)

conversation(
  "asks before leaving plan mode",
  {
    session: { modes },
    turns: { "": [asking(plan), asking({ kind: "switch_mode" }, onlyRejects), done] }
  },
  async (side) => {
    const said = tell(side, "go")
    await side.untilEvent("the plan", isQuestion)
    const first = await side.ask(
      side.agents.answerQuestion("session-1", questionId(side), chosen("Allow"))
    )
    await side.untilEvent("the second", isQuestion, 2)
    const second = await side.ask(
      side.agents.replyToQuestion("session-1", questionId(side, 1), { text: "" })
    )
    return [first, second, await said]
  }
)

conversation(
  "follows a change of mode when it decides whether to ask",
  {
    session: { modes },
    turns: {
      first: [asking({ title: "Run ls" }), done],
      second: [
        { update: { sessionUpdate: "current_mode_update", currentModeId: "default" } },
        asking({ title: "Run ls" }),
        done
      ]
    }
  },
  async (side) => {
    const changed = await side.ask(side.agents.setMode("session-1", "read-only"))
    const said = tell(side, "first")
    await side.untilEvent("a question", isQuestion)
    const answered = await side.ask(
      side.agents.answerQuestion("session-1", questionId(side), chosen("Reject"))
    )
    return [changed, answered, await said, await tell(side, "second")]
  }
)

conversation(
  "drops a question when the turn is stopped",
  {
    session: { modes: planning },
    turns: { "": [asking({ title: "Run ls" }), until("session/cancel"), { stop: "cancelled" }] }
  },
  async (side) => {
    const said = tell(side, "go")
    await side.untilEvent("a question", isQuestion)
    const stopped = await side.ask(side.agents.cancel("session-1"))
    await side.untilEvent("the end of the question", isQuestionDone)
    return [stopped, await said]
  }
)

conversation(
  "refuses requests it can't understand",
  {
    turns: {
      "": [
        asking({}, { options: [] }),
        { ask: "session/request_permission", params: { sessionId: "session-1" } },
        { ask: "session/request_permission", params: { options: "none" } },
        { ask: "fs/read_text_file", params: { sessionId: "session-1", path: "/etc/hosts" } },
        { ask: "terminal/create", params: { sessionId: "session-1", command: "ls" } },
        { ask: "made/up", params: {} },
        done
      ]
    }
  },
  (side) => tell(side, "go")
)

same(
  "keeps a bot in the mode it was given",
  { session: { modes }, turns: { "": [asking(plan), asking({ title: "Run ls" }), done] } },
  async (side) => {
    const opened = await open(side, { bot: true })
    return [opened, await tell(side, "go")]
  }
)

conversation("has nothing to answer when nothing was asked", {}, async (side) => [
  await side.ask(side.agents.answerQuestion("session-1", "none", chosen("Allow"))),
  await side.ask(side.agents.replyToQuestion("session-1", "none", { text: "hi" })),
  await tell(side, "hello")
])

void play("asks through a plain agent")

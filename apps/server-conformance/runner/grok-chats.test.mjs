import { hasText, permission, say, slowly, think, tool, toolUpdate, until } from "./acp-scripts.mjs"
import { isEnd, isQuestion, questionId, scenariosFor, sleepAWhile } from "./scenarios.mjs"

const base = { turns: { "": [say("Hello"), { stop: "end_turn" }] } }
const { same, say: tell, conversation, play } = scenariosFor("grok-build", base, "session-1")

const done = { stop: "end_turn" }
const from = (promptId, move) => ({ ...move, meta: { promptId } })
const grok = (sessionUpdate, more = {}, sessionId = "session-1") => ({
  notify: "_x.ai/session_notification",
  params: { sessionId, update: { sessionUpdate, ...more } }
})
const wrapped = (sessionUpdate, more = {}) => ({
  notify: "x.ai/session_notification",
  params: {
    method: "x.ai/session_notification",
    params: { sessionId: "session-1", update: { sessionUpdate, ...more } }
  }
})
const spawned = (childId, more = {}, sessionId = "session-1") => ({
  notify: "_x.ai/session/update",
  params: {
    sessionId,
    update: { sessionUpdate: "subagent_spawned", child_session_id: childId, ...more }
  }
})
const finished = (childId, status, sessionId = "session-1") => ({
  notify: "x.ai/session/update",
  params: {
    sessionId,
    update: { sessionUpdate: "subagent_finished", child_session_id: childId, status }
  }
})
const child = (session, move) => ({ ...move, session })

conversation(
  "names messages and tells comments from answers",
  {
    turns: {
      first: [
        {
          update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "first" } }
        },
        think("Hmm"),
        say("Let me look"),
        tool("t1", { kind: "read" }),
        toolUpdate("t1", { status: "completed" }),
        say("Found "),
        say("it"),
        done
      ],
      second: slowly([
        from("p1", say("One")),
        grok("tool_call_delta_chunk"),
        grok("response_completed"),
        grok("response_started", { message_id: "given" }),
        from("p1", say("Two")),
        from("p2", say("Three")),
        from("p2", say("Four", { messageId: "own" })),
        from("p2", say("Five", { phase: "commentary" })),
        wrapped("turn_completed", { prompt_id: "p2" }),
        done
      ]),
      third: [say("", {}), say("Final", { phase: "final" }), done],
      fourth: [tool("t2"), done]
    }
  },
  async (side) => {
    const outcomes = []
    for (const text of ["first", "second", "third", "fourth"]) outcomes.push(await tell(side, text))
    return outcomes
  }
)

conversation(
  "shows what its helpers do",
  {
    turns: {
      "": slowly([
        tool("a", {
          title: "task",
          rawInput: { description: "Look around", prompt: "Look", subagent_type: "explore" }
        }),
        spawned("child-1", { description: "Look around", subagent_type: "explore" }),
        child("child-1", say("From the child")),
        child("child-1", tool("inner", { kind: "read" })),
        child("child-1", { update: { sessionUpdate: "plan", entries: [] } }),
        child("child-1", tool("deeper", { title: "Task", rawInput: { description: "Deeper" } })),
        spawned("child-2", { description: "Deeper" }, "child-1"),
        child("child-2", say("From the grandchild")),
        finished("child-2", "failed", "child-1"),
        finished("child-1", "completed"),
        toolUpdate("a", { status: "completed", rawOutput: { type: "Text", text: "Started" } }),
        tool("b", { title: "Other", rawInput: { variant: "Task", description: "Second" } }),
        toolUpdate("b", {
          status: "completed",
          rawOutput: { type: "Text", text: "ok\nsubagent_id: child-3\n" }
        }),
        spawned("child-4", { resumed_from: "child-1", description: "Nobody" }),
        tool("c", {
          title: "Message",
          _meta: { "x.ai/tool": { kind: "active_agent_message" } },
          rawInput: { subagent_id: "child-1", text: "Hurry" }
        }),
        finished("unknown", "completed"),
        finished("child-3", "strange"),
        say("Done"),
        done
      ])
    }
  },
  (side) => tell(side, "go")
)

const plan = (params) => ({ ask: "_x.ai/exit_plan_mode", params })
const inSession = (more = {}) => ({ sessionId: "session-1", ...more })
const planAnswer = (answers, note) => ({
  outcome: "answered",
  answers: { grok_exit_plan_mode: { answers, ...(note && { note }) } }
})

conversation(
  "asks about its plan",
  {
    turns: {
      "": [
        plan(inSession({ planContent: "# Plan" })),
        plan(inSession()),
        { ask: "x.ai/exit_plan_mode", params: { method: "x", params: inSession() } },
        plan(inSession({ planContent: "" })),
        plan(inSession()),
        plan(inSession()),
        plan({}),
        done
      ]
    }
  },
  async (side) => {
    const said = tell(side, "go")
    const replies = [
      planAnswer(["Implement plan"]),
      planAnswer(["Abandon plan"]),
      planAnswer(["Keep planning"], " smaller "),
      planAnswer(["Use tabs"]),
      { outcome: "cancelled" }
    ]
    const outcomes = []
    for (const [at, reply] of replies.entries()) {
      await side.untilEvent("a plan", isQuestion, at + 1)
      outcomes.push(
        await side.ask(side.agents.answerQuestion("session-1", questionId(side, at), reply))
      )
    }
    await side.untilEvent("the last plan", isQuestion, 6)
    outcomes.push(
      await side.ask(
        side.agents.replyToQuestion("session-1", questionId(side, 5), { text: "Do it differently" })
      )
    )
    return [...outcomes, await said]
  }
)

const questions = [
  {
    question: "Which colour?",
    options: [
      { label: "Red", description: "Warm", preview: "#f00" },
      { label: "Blue" },
      { name: "Wrong" }
    ]
  },
  { question: "Which sizes?", multiSelect: true, options: [{ label: "S" }, { label: "L" }] },
  { question: "No options" },
  "not a question"
]
const asks = (params) => ({ ask: "_x.ai/ask_user_question", params })

conversation(
  "asks the user",
  {
    turns: {
      "": [
        asks(inSession({ questions })),
        asks(inSession({ questions })),
        asks(inSession({ questions })),
        asks(inSession({ questions: [] })),
        asks({ questions }),
        permission({ title: "Run ls" }),
        done
      ]
    }
  },
  async (side) => {
    const said = tell(side, "go")
    await side.untilEvent("the first", isQuestion)
    const first = await side.ask(
      side.agents.answerQuestion("session-1", questionId(side), {
        outcome: "answered",
        answers: {
          "Which colour?": { answers: ["Red"], note: "deep" },
          "Which sizes?": { answers: ["S", "L", "Huge"] }
        }
      })
    )
    await side.untilEvent("the second", isQuestion, 2)
    const second = await side.ask(
      side.agents.answerQuestion("session-1", questionId(side, 1), {
        outcome: "answered",
        answers: { "Which colour?": { answers: ["Green"] }, "Which sizes?": { answers: [] } }
      })
    )
    await side.untilEvent("the third", isQuestion, 3)
    const third = await side.ask(
      side.agents.replyToQuestion("session-1", questionId(side, 2), { text: "You choose" })
    )
    return [first, second, third, await said]
  }
)

for (const [name, response] of Object.entries({
  "is queued": { result: { result: { status: "queued" } } },
  "is dropped": { result: { status: "dropped" } },
  "is refused": { error: { code: -32601, message: "Method not found" } }
})) {
  conversation(
    `interjects when it ${name}`,
    {
      turns: { "": [say("Working"), ...["session/cancel"].map(until), { stop: "cancelled" }] },
      responses: { "_x.ai/interject": response }
    },
    async (side) => {
      const early = await side.ask(side.agents.steer("session-1", { text: "early" }))
      const said = tell(side, "go")
      await side.untilEvent("the work", hasText("Working"))
      const attachments = [
        { name: "a.txt", mimeType: "text/plain", kind: "file", sizeBytes: 3, path: "/tmp/a.txt" }
      ]
      const steered = await side.ask(
        side.agents.steer("session-1", { text: "faster", attachments })
      )
      const stopped = await side.ask(side.agents.cancel("session-1"))
      return [early, steered, stopped, await said]
    }
  )
}

const queue = (runningPromptId, sessionId = "session-1") => ({
  notify: "_x.ai/queue/changed",
  params: { sessionId, runningPromptId }
})

conversation(
  "runs a turn of its own for a late interjection",
  {
    turns: {
      "": [
        say("Hello"),
        {
          stop: "end_turn",
          after: slowly([
            queue("ordinary"),
            queue("interject-fallback-1"),
            queue("interject-fallback-1"),
            from("interject-fallback-1", say("Late")),
            grok("turn_completed", { prompt_id: "other" }),
            grok("turn_completed", { prompt_id: "interject-fallback-1", stop_reason: "stopped" })
          ])
        }
      ]
    }
  },
  async (side) => {
    const said = await tell(side, "go")
    await side.untilEvent("the end of the second turn", isEnd, 2)
    return said
  }
)

const retry = (more, sessionId) => grok("retry_state", more, sessionId)
const broken = { code: -32603, message: "Internal error", data: { details: "It broke" } }
const quickFailures = {
  auth: [retry({ type: "failed", error_type: "auth" }), { fail: broken }],
  free: [
    retry({
      type: "exhausted",
      is_rate_limited: true,
      reason:
        "API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used it all"
    }),
    { fail: broken }
  ],
  credits: [
    retry({
      type: "failed",
      error_type: "api",
      message: "API error (status 402 Payment Required): Add credits"
    }),
    { fail: broken }
  ],
  forbidden: [
    retry({
      type: "failed",
      error_type: "api",
      message: "API error (status 403 Forbidden): You have run out of credits"
    }),
    { fail: broken }
  ],
  other: [
    retry({ type: "failed", error_type: "api", message: "API error (status 500): Oops" }),
    { fail: broken }
  ],
  "of a child": [retry({ type: "failed", error_type: "auth" }, "child-1"), { fail: broken }],
  recovered: [retry({ type: "failed", error_type: "auth" }), say("Fine"), done]
}

const failures = Object.fromEntries(
  Object.entries(quickFailures).map(([name, moves]) => [name, slowly(moves)])
)

conversation(
  "explains why a turn failed",
  { turns: { ...failures, ...base.turns } },
  async (side) => {
    const outcomes = {}
    for (const name of Object.keys(failures)) outcomes[name] = await tell(side, name)
    outcomes.after = await tell(side, "hello")
    return outcomes
  }
)

same(
  "adds its tools' settings at the start",
  {
    files: {
      "home/.grok/config.toml": '[skills]\ndisabled = ["mine", "other"]\n',
      "home/.grok/managed_config.toml": '[skills]\ndisabled = ["managed", 3]\n'
    }
  },
  async (side) => {
    const account = {
      id: "work",
      profileKind: "managed",
      env: { GROK_CONFIG: '{"theme":"dark","skills":{"disabled":["mine","own"],"x":1}}' },
      unsetEnv: []
    }
    const gateway = { name: "codevisor", url: "http://127.0.0.1:1/mcp", bearerToken: "secret" }
    const opened = await side.ask(
      side.agents.createAgentSession("grok-build", side.folder, side.sink, account, gateway)
    )
    await sleepAWhile()
    return opened
  }
)

void play("chats with Grok")

import { hasText, say, slowly, think, tool, toolUpdate, until } from "./acp-scripts.mjs"
import { isQuestion, questionId, scenariosFor } from "./scenarios.mjs"

const base = { turns: { "": [say("Hello"), { stop: "end_turn" }] } }
const { same, say: tell, conversation, play } = scenariosFor("cursor", base, "session-1")

const done = { stop: "end_turn" }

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
        tool("t1"),
        toolUpdate("t1", { status: "completed" }),
        say("Found "),
        say("it"),
        done
      ],
      second: [
        say("Er"),
        say("ror"),
        say(": of my ways"),
        {
          update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "echo" } }
        },
        say("One", { messageId: "own" }),
        say("Two", { phase: "commentary" }),
        done
      ],
      third: [say("Error: Retr"), tool("t2"), say("Upgrade your"), done]
    }
  },
  async (side) => {
    const outcomes = []
    for (const text of ["first", "second", "third"]) outcomes.push(await tell(side, text))
    return outcomes
  }
)

const ends = {
  "non retriable": "Error: NonRetriableError: [permission_denied] Not for you",
  action: "Error: ActionRequiredError:",
  "action detail": "Error: ActionRequiredError: Pay up",
  stopped: "Error: CancelledError: gone",
  "signed out": "Error: [unauthenticated] Log in",
  upgrade: "Upgrade your plan to continue",
  payment: " Add a payment method to continue\n",
  "sign in": "Please sign in to continue",
  settings: "Check your settings to continue"
}

conversation(
  "explains why a turn ended",
  {
    turns: Object.fromEntries(
      Object.entries(ends).map(([name, text]) => [
        name,
        [say("Working"), say(text.slice(0, 9)), say(text.slice(9)), done]
      ])
    )
  },
  async (side) => {
    const outcomes = {}
    for (const name of Object.keys(ends)) outcomes[name] = await tell(side, name)
    return outcomes
  }
)

const unavailable = "Error: RetriableError: [unavailable] Error"
const goOn = "Please continue."

conversation(
  "tries again when Cursor is unavailable",
  {
    turns: {
      go: [say("Working"), say(unavailable), done],
      [goOn]: [
        [say("Error: RetriableError: [deadline_exceeded] slow"), done],
        [say("Finished"), done]
      ]
    }
  },
  (side) => tell(side, "go")
)

conversation(
  "gives up when Cursor stays unavailable",
  { turns: { go: [say(unavailable), done], [goOn]: [say(unavailable), done] } },
  (side) => tell(side, "go")
)

const isRetrying = ({ payload }) => payload?.retrying !== undefined

conversation(
  "stops while it waits to try again",
  { turns: { go: [say(unavailable), done] } },
  async (side) => {
    const said = tell(side, "go")
    await side.untilEvent("the wait", isRetrying)
    return [await side.ask(side.agents.cancel("session-1")), await said]
  }
)

conversation(
  "stops while it works",
  { turns: { go: [say("Working"), until("session/cancel"), say("Late"), { stop: "cancelled" }] } },
  async (side) => {
    const said = tell(side, "go")
    await side.untilEvent("the work", hasText("Working"))
    return [await side.ask(side.agents.cancel("session-1")), await said, await tell(side, "go on")]
  }
)

conversation(
  "fails a turn it can't finish",
  { turns: { go: [say("Working"), { fail: { code: -32603, message: "Internal error: Oops" } }] } },
  (side) => tell(side, "go")
)

const task = (more) => ({ rawInput: { _toolName: "task", ...more } })
const announced = (sessionUpdate, childId, more = {}, session = "session-1") => ({
  update: { sessionUpdate, subagentSessionId: childId, ...more },
  session
})
const child = (session, move) => ({ ...move, session })

conversation(
  "shows what its helpers do",
  {
    turns: {
      "": slowly([
        tool("a", task({ description: "Look around", prompt: "Look", subagentType: "explore" })),
        announced("subagent_spawned", "child-1", {
          _meta: { cursor: { toolCallId: "a", agentId: "agent-1" } }
        }),
        child("child-1", say("From the child")),
        child("child-1", tool("inner", { kind: "read" })),
        child("child-1", { update: { sessionUpdate: "plan", entries: [] } }),
        child("child-1", tool("deeper", task({ subagentType: { custom: "tester" } }))),
        announced(
          "subagent_spawned",
          "child-2",
          { _meta: { cursor: { toolCallId: "deeper" } } },
          "child-1"
        ),
        child("child-2", think("From the grandchild")),
        announced("subagent_state_update", "child-2", { state: "disconnected" }, "child-1"),
        announced("subagent_state_update", "child-1", { state: "running" }),
        toolUpdate("a", { status: "completed", rawOutput: { isBackground: true } }),
        announced("subagent_state_update", "child-1", { state: "completed" }),
        {
          notify: "cursor/task",
          params: {
            toolCallId: "a",
            agentId: "agent-1",
            durationMs: 12,
            model: "fast",
            subagentType: { unspecified: {} }
          }
        },
        { ask: "cursor/task", params: { toolCallId: "z", description: "Unknown" } },
        { ask: "cursor/task", params: {} },
        announced("subagent_spawned", "child-3"),
        done
      ])
    }
  },
  (side) => tell(side, "go")
)

const todo = (id, status) => ({ id, content: `Do ${id}`, status })
const todos = (list, more = {}) => ({ toolCallId: "todo", todos: list, ...more })

conversation(
  "keeps a list of things to do and shows its pictures",
  {
    turns: {
      "": [
        {
          notify: "cursor/update_todos",
          params: todos([todo("a", "pending"), todo("b", "in_progress")])
        },
        {
          ask: "cursor/update_todos",
          params: todos([todo("b", "cancelled"), todo("c", "odd"), { id: "d", content: "" }], {
            merge: true
          })
        },
        { ask: "cursor/update_todos", params: { todos: [] } },
        { notify: "cursor/update_todos", params: todos([]) },
        {
          notify: "cursor/generate_image",
          params: {
            toolCallId: "image",
            description: "A cat",
            filePath: "/tmp/cat.png",
            referenceImagePaths: ["/tmp/dog.png"]
          }
        },
        { ask: "cursor/generate_image", params: { toolCallId: "image-2" } },
        { ask: "cursor/generate_image", params: { description: "No id" } },
        done
      ]
    }
  },
  (side) => tell(side, "go")
)

const colours = {
  toolCallId: "ask",
  title: "Colours",
  questions: [
    {
      id: "one",
      prompt: "Which colour?",
      options: [{ id: "r", label: "Red" }, { id: "b", label: "Blue" }, { id: 3 }]
    },
    {
      id: "many",
      prompt: "Which sizes?",
      allowMultiple: true,
      options: [
        { id: "s", label: "S" },
        { id: "l", label: "L" }
      ]
    },
    { id: "none", prompt: "Nothing", options: [] }
  ]
}
const asks = (params) => ({ ask: "cursor/ask_question", params })
const plans = (params) => ({ ask: "cursor/create_plan", params })
const planned = (answers, note) => ({
  outcome: "answered",
  answers: { cursor_create_plan: { answers, ...(note && { note }) } }
})

const answerEach = async (side, replies) => {
  const outcomes = []
  for (const [at, reply] of replies.entries()) {
    await side.untilEvent(`question ${at}`, isQuestion, at + 1)
    outcomes.push(await side.ask(reply(questionId(side, at))))
  }
  return outcomes
}

conversation(
  "asks the user",
  { turns: { "": [...Array(5).fill(asks(colours)), asks({}), asks({ toolCallId: "x" }), done] } },
  async (side) => {
    const answer = (value) => (id) => side.agents.answerQuestion("session-1", id, value)
    const reply = (value) => (id) => side.agents.replyToQuestion("session-1", id, value)
    const said = tell(side, "go")
    const outcomes = await answerEach(side, [
      answer({
        outcome: "answered",
        answers: { one: { answers: ["Blue"] }, many: { answers: ["S", "L", "XL"] } }
      }),
      answer({ outcome: "answered", answers: { one: { answers: ["Green"] } } }),
      answer({ outcome: "cancelled" }),
      reply({ text: "You choose" }),
      reply({ text: "", attachments: [] })
    ])
    return [outcomes, await said]
  }
)

const plan = { toolCallId: "plan", plan: "# Plan", name: "Refactor", overview: "Tidy up" }

conversation(
  "asks about its plan",
  {
    turns: {
      "": [
        plans({ ...plan, todos: [todo("a", "pending")] }),
        plans({ ...plan, plan: "", overview: "" }),
        plans(plan),
        plans(plan),
        plans(plan),
        plans({ toolCallId: "no-plan" }),
        done
      ]
    }
  },
  async (side) => {
    const answer = (value) => (id) => side.agents.answerQuestion("session-1", id, value)
    const said = tell(side, "go")
    const outcomes = await answerEach(side, [
      answer(planned(["Accept plan"])),
      answer(planned(["Reject plan"], " Too long ")),
      answer(planned(["Shorter please"])),
      answer({ outcome: "cancelled" }),
      (id) => side.agents.replyToQuestion("session-1", id, { text: "Start over" })
    ])
    return [outcomes, await said]
  }
)

const options = [
  {
    type: "select",
    id: "fast",
    name: "Fast",
    description: "Costs more",
    category: "other",
    currentValue: "true",
    options: [
      { value: "true", name: "On" },
      { value: "false", name: "Off" }
    ]
  },
  {
    type: "select",
    id: "context",
    name: "Context",
    currentValue: "max",
    options: [{ value: "max", name: "Max" }]
  },
  {
    type: "select",
    id: "model",
    name: "Model",
    category: "model",
    currentValue: "a",
    options: [{ value: "a", name: "A" }]
  }
]
const modes = {
  currentModeId: "agent",
  availableModes: [
    { id: "agent", name: "Agent" },
    { id: "plan", name: "Plan" },
    { id: "ask", name: "Ask" },
    { id: "debug", name: "Debug" }
  ]
}

conversation(
  "changes its speed",
  {
    session: { modes, configOptions: options },
    responses: { "session/set_config_option": { result: { configOptions: options } } },
    turns: {
      "": [{ update: { sessionUpdate: "config_option_update", configOptions: options } }, done]
    }
  },
  async (side) => [
    await side.ask(side.agents.setConfigOption("session-1", "speed", "fast")),
    await side.ask(side.agents.setConfigOption("session-1", "speed", "standard")),
    await side.ask(side.agents.setConfigOption("session-1", "model", "a")),
    await tell(side, "go")
  ]
)

same("describes itself", { session: { modes, configOptions: options } }, (side) =>
  side.ask(side.agents.inspectHarness("cursor", side.folder))
)

void play("chats with Cursor")

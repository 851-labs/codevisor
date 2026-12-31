import {
  assistant,
  began,
  idle,
  init,
  prose,
  reply,
  result,
  state,
  text,
  toolUse
} from "./claude-scripts.mjs"
import { isEnd, isQuestion, scenariosFor, sleepAWhile } from "./scenarios.mjs"

const { conversation, open, same, say, play } = scenariosFor("claude-code", {})

const ending = (...moves) => ({ turns: { "": [init(), state("running"), ...moves, ...idle] } })
const failing = (name, ...moves) =>
  conversation(`ends when ${name}`, ending(...moves), async (side) => [await say(side, "Go")])
const saysError = (error, words) =>
  assistant([prose(words)], { stop_reason: "stop_sequence" }, { error })
const broken = result({ subtype: "error_during_execution" })

failing(
  "signed out",
  saysError("authentication_failed", "Invalid API key · Please run /login"),
  result({ is_error: true, result: "Invalid API key · Please run /login", api_error_status: 401 })
)
failing(
  "the model is gone",
  saysError("model_not_found", "There's an issue with the selected model"),
  result({ is_error: true, api_error_status: 404 })
)
failing(
  "the request is refused",
  saysError("invalid_request", "Prompt is too long"),
  result({ is_error: true })
)
failing("the organization is refused", saysError("oauth_org_not_allowed", ""), broken)
failing("the budget is used up", result({ subtype: "error_max_budget_usd" }))
failing("the output is malformed", result({ subtype: "error_max_structured_output_retries" }))
failing("Claude refuses", result({ stop_reason: "refusal" }))
failing(
  "the session limit is reached",
  {
    say: {
      type: "rate_limit_event",
      rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1900000000 }
    }
  },
  saysError("rate_limit", "You've hit your session limit · resets 3pm"),
  result({ is_error: true, result: "You've hit your session limit · resets 3pm" })
)
failing(
  "the credits are gone",
  saysError("billing_error", "Credit balance is too low"),
  result({ is_error: true, result: "Credit balance is too low" })
)
failing(
  "a limit is only known from the account",
  {
    say: {
      type: "rate_limit_event",
      rate_limit_info: {
        status: "rejected",
        rateLimitType: "seven_day",
        overageDisabledReason: "out_of_credits",
        canUserPurchaseCredits: true
      }
    }
  },
  saysError("rate_limit", "Nope"),
  result({ is_error: true, result: "Nope" })
)
failing(
  "a plain reply is a limit",
  assistant([prose("You've hit your weekly limit · resets Friday")], {
    stop_reason: "stop_sequence"
  }),
  result({ result: "You've hit your weekly limit · resets Friday" })
)

const rounds = (...turns) => ({
  turns: { "": [turns[0]], "Please continue.": turns.slice(1), Go: turns[0] }
})
const overloaded = (...moves) => [
  saysError("overloaded", "API Error: 529 Overloaded"),
  ...moves,
  result({ is_error: true, result: "API Error: 529 Overloaded" })
]

conversation(
  "retries an overloaded reply",
  rounds([init(), state("running"), ...overloaded()], reply("Better", "msg_2")),
  async (side) => [await say(side, "Go")]
)

conversation(
  "gives up on an overloaded reply",
  rounds([init(), ...overloaded()], overloaded()),
  async (side) => [await say(side, "Go")]
)

conversation(
  "cancels while waiting to retry",
  rounds([init(), ...overloaded()], reply("Better", "msg_2")),
  async (side) => {
    const answered = say(side, "Go")
    await side.untilEvent("the retry", ({ payload }) => payload?.retrying !== undefined)
    const cancelled = await side.ask(side.agents.cancel(side.session))
    return [cancelled, await answered]
  }
)

conversation(
  "continues a reply that was cut off",
  rounds(
    [init(), began(), text("Half"), result({ stop_reason: "max_tokens" })],
    [result({ subtype: "error_max_turns" })],
    reply("The rest", "msg_2")
  ),
  async (side) => [await say(side, "Go")]
)

const dying = (code, ...moves) =>
  [init(), state("running"), began(), text("Half"), ...moves].concat({
    exit: code
  })
const comesBack = {
  "Your previous process was interrupted and restarted. Any tool call that was in flight did not complete and any background commands it started are gone. Continue the task from where it left off, re-running whatever was interrupted.":
    reply("Back", "msg_2")
}

for (const [name, moves] of Object.entries({
  crashes: dying(1, { stderr: "Error: boom\nsk-ant-abc123\n" }),
  stops: dying(0),
  "crashes with a question open": dying(
    3,
    assistant([toolUse("t1", "Bash", {})], { stop_reason: "tool_use" }),
    {
      ask: {
        subtype: "can_use_tool",
        tool_name: "AskUserQuestion",
        input: { questions: [{ question: "Which?", options: [{ label: "This" }] }] },
        tool_use_id: "t2"
      }
    },
    {
      say: {
        type: "system",
        subtype: "task_started",
        task_id: "b1",
        description: "Serve",
        task_type: "local_bash"
      }
    },
    { wait: 50 }
  )
})) {
  conversation(
    `carries on when Claude ${name}`,
    { turns: { Go: moves, ...comesBack } },
    async (side) => {
      await side.ask(side.agents.setMode(side.session, "bypassPermissions"))
      const answered = await say(side, "Go")
      return [answered, await say(side, Object.keys(comesBack)[0])]
    }
  )
}

conversation(
  "cancels while Claude comes back",
  { turns: { Go: dying(1), ...comesBack } },
  async (side) => {
    const answered = say(side, "Go")
    await side.untilEvent(
      "the end of the process",
      ({ payload }) => payload?.runtimeState === "idle"
    )
    const cancelled = await side.ask(side.agents.cancel(side.session))
    return [cancelled, await answered]
  }
)

conversation(
  "loads again after a crash between turns",
  { turns: { One: [init(), ...reply(), { wait: 60 }, { exit: 2 }], "": [init(), ...reply()] } },
  async (side) => {
    const first = await say(side, "One")
    await side.untilEvent("the end", isEnd)
    await sleepAWhile()
    await sleepAWhile()
    const second = await say(side, "Two")
    const loaded = await side.ask(
      side.agents.loadAgentSession("claude-code", side.session, side.folder, side.sink)
    )
    return [first, second, loaded, await say(side, "Three")]
  }
)

const id = "11111111-1111-4111-8111-111111111111"
const load = (side) =>
  side.ask(side.agents.loadAgentSession("claude-code", id, side.folder, side.sink))
const noConversation = result({
  subtype: "error_during_execution",
  num_turns: 0,
  errors: [`No conversation found with session ID: ${id}`]
})

for (const [name, script] of Object.entries({
  "is too old": { version: "1.9.9 (Claude Code)" },
  "has no version": { version: "Claude" },
  "can't tell its version": { versionFails: true },
  "dies at once": { dies: "Error: bad settings\n" },
  "forgot the chat": {
    responses: { initialize: { before: [noConversation, { exit: 1 }], silent: true } }
  }
})) {
  same(`starts a Claude that ${name}`, script, async (side) => {
    const opened = await open(side)
    if (opened.value === undefined) return [opened, undefined]
    return [opened, await say(side, "Go")]
  })
  same(`loads a chat from a Claude that ${name}`, { ...script }, async (side) => [await load(side)])
}

conversation(
  "answers from a Claude that won't introduce itself",
  { responses: { initialize: { error: "Not today" } }, turns: { "": [init(), ...reply()] } },
  async (side) => [await say(side, "Go")]
)

conversation(
  "asks and is ended",
  {
    turns: {
      "": [
        init(),
        {
          ask: {
            subtype: "can_use_tool",
            tool_name: "AskUserQuestion",
            input: { questions: [{ question: "Which?", options: [] }] },
            tool_use_id: "t1"
          }
        },
        { wait: 100 },
        result(),
        ...idle
      ]
    }
  },
  async (side) => {
    const answered = await say(side, "Go")
    await side.untilEvent("the question", isQuestion)
    return [answered]
  }
)

void play("Claude failing")

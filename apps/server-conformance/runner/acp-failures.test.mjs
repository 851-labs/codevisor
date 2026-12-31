import { hasText, say, until } from "./acp-scripts.mjs"
import { scenariosFor, sleepAWhile } from "./scenarios.mjs"

const base = { turns: { "": [say("Hello"), { stop: "end_turn" }] } }
const { same, open, say: tell, conversation, play } = scenariosFor("goose", base, "session-1")

const internal = (message, data) => ({ code: -32603, message, ...(data && { data }) })

const refusals = {
  "sign in": { code: -32000, message: "Sign in first" },
  "sign in by words": internal("Authentication required to continue"),
  "gemini quota": {
    code: 429,
    message:
      "You have exhausted your daily quota on this model. Your quota will reset after 3h4m5s.\n\n💡 Tip: buy more"
  },
  "gemini no quota": { code: 429, message: "Quota exceeded, limit: 0, model: x" },
  "gemini busy": { code: 429, message: "Slow down" },
  "codex limit": internal("Internal error: You've hit your usage limit.", {
    codexErrorInfo: "usageLimitExceeded"
  }),
  "codex other": internal("Internal error: Broken", { codexErrorInfo: "other" }),
  "claude limit": internal("Internal error: You've hit your limit · resets 3pm (Europe/Paris)", {
    errorKind: "rate_limit"
  }),
  "claude rate": internal("Internal error: Rate limited", { errorKind: "rate_limit" }),
  "claude billing": internal("Internal error: Card declined", { errorKind: "billing_error" }),
  credits: internal("Your credit balance is too low to access the API"),
  forbidden: internal("Internal error: Your organization has disabled this", {
    httpStatusCode: 403
  }),
  "forbidden by name": internal("Not allowed", { errorKind: "permission_error" }),
  "forbidden by code": { code: 403, message: "Forbidden" },
  detailed: internal("Internal error", { details: "It broke", statusCode: 500 }),
  plain: internal("Internal error: It broke"),
  empty: { code: -32603, message: "" },
  invalid: { code: -32602, message: "Invalid params" },
  missing: { code: -32002, message: "Resource not found: session" }
}

const asked = Object.keys(refusals)
const refusalTurns = Object.fromEntries(
  asked.map((name) => [name, [say(name), { fail: refusals[name] }]])
)

for (const part of [asked.slice(0, 7), asked.slice(7, 13), asked.slice(13)]) {
  conversation(
    `explains a refusal: ${part[0]} to ${part.at(-1)}`,
    { turns: refusalTurns },
    async (side) => {
      const outcomes = {}
      for (const name of part) outcomes[name] = await tell(side, name)
      return outcomes
    }
  )
}

conversation(
  "reports odd ways to stop",
  {
    turns: {
      refusal: [{ stop: "refusal" }],
      tokens: [{ stop: "max_tokens" }],
      requests: [{ stop: "max_turn_requests" }],
      other: [{ stop: "something_else" }]
    }
  },
  async (side) => {
    const outcomes = []
    for (const text of ["refusal", "tokens", "requests", "other"]) {
      outcomes.push(await tell(side, text))
    }
    return outcomes
  }
)

const exits = (code, words) => ({
  turns: { "": [say("Working"), ...words.map((stderr) => ({ stderr })), { exit: code }] }
})

conversation("notices when the agent quits in the middle", exits(3, []), async (side) => {
  const said = await tell(side, "go")
  await sleepAWhile()
  return [said, side.agents.loadedAgentSessionIds()]
})

same("fails a turn when the agent quits", exits(1, ["Error: out of memory\n"]), async (side) => {
  await open(side)
  const { failure } = await tell(side, "go")
  return failure.operation
})

conversation(
  "keeps going after the agent quits between turns",
  { turns: { "": [say("Bye"), { stop: "end_turn", after: [{ exit: 0 }] }] } },
  async (side) => {
    const said = await tell(side, "go")
    await sleepAWhile()
    await sleepAWhile()
    const again = await tell(side, "more")
    return [said, again.failure !== undefined]
  }
)

same("explains a start that dies", { dies: "Error: bad configuration file\n" }, async (side) => [
  await open(side),
  await side.ask(side.agents.probeHarnessAuth("goose"))
])

same("explains a start that dies without a word", { dies: "" }, async (side) => [
  await open(side),
  await side.ask(side.agents.probeHarnessAuth("goose"))
])

for (const [name, refusal] of Object.entries({
  plainly: { code: -32603, message: "Internal error: Not today" },
  "for lack of a sign-in": { code: -32000, message: "Authentication required" }
})) {
  same(
    `explains a refused start ${name}`,
    { responses: { initialize: { error: refusal } } },
    async (side) => [
      await open(side),
      await side.ask(side.agents.probeHarnessAuth("goose")),
      await side.ask(side.agents.inspectHarness("goose", side.folder)),
      await side.ask(side.agents.listAgentSessions("goose"))
    ]
  )
  same(
    `explains a refused chat ${name}`,
    { responses: { "session/new": { error: refusal } } },
    async (side) => [
      await open(side),
      await side.ask(side.agents.probeHarnessAuth("goose")),
      await side.ask(side.agents.inspectHarness("goose", side.folder))
    ]
  )
}

same("explains a missing program", { programs: ["something-else"] }, async (side) => [
  await open(side),
  await side.ask(side.agents.probeHarnessAuth("goose")),
  await side.ask(side.agents.listAgentSessions("goose"))
])

const load = (side) =>
  side.ask(side.agents.loadAgentSession("goose", "session-1", side.folder, side.sink))

for (const [name, refusal] of Object.entries({
  "is gone": { code: -32002, message: "Resource not found: session-1" },
  "is broken": { code: -32603, message: "Internal error", data: { details: "Session not found" } },
  "needs a sign-in": { code: -32000, message: "Authentication required" }
})) {
  same(
    `explains a chat that ${name}`,
    {
      hello: { agentCapabilities: { loadSession: true } },
      responses: { "session/load": { error: refusal } }
    },
    async (side) => [await load(side), side.agents.loadedAgentSessionIds()]
  )
}

same("can't load what the agent can't load", {}, load)

conversation(
  "closes a chat in the middle of a turn",
  { turns: { "": [say("Working"), until("never"), { stop: "end_turn" }] } },
  async (side) => {
    const said = tell(side, "go")
    await side.untilEvent("the work", hasText("Working"))
    return [await side.ask(side.agents.closeAgentSession("session-1")), await said]
  }
)

void play("explains what goes wrong with a plain agent")

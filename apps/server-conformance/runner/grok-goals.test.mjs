import { configOptions, hasText, modes, say, slowly, until } from "./acp-scripts.mjs"
import { isEnd, scenariosFor } from "./scenarios.mjs"

const base = { turns: { "": [say("Hello"), { stop: "end_turn" }] } }
const { same, say: tell, conversation, play } = scenariosFor("grok-build", base, "session-1")

const goal = (status, more = {}) => ({
  notify: "_x.ai/session_notification",
  params: {
    sessionId: "session-1",
    update: { sessionUpdate: "goal_updated", status, objective: "Win", ...more }
  }
})
const setGoal = (side, update) => side.ask(side.agents.setGoal("session-1", update))

conversation(
  "reports how a goal is going",
  {
    turns: {
      "": slowly([
        goal("active", { planning: true, tokens_used: 5, token_budget: 100, elapsed_ms: 1500 }),
        goal("active", { verifying_completion: true, tokens_used: "5" }),
        ...["user_paused", "blocked", "infra_paused", "budget_limited", "complete"].map((status) =>
          goal(status)
        ),
        goal("unheard of"),
        goal("active", { objective: 3 }),
        goal("cleared"),
        { stop: "end_turn" }
      ])
    }
  },
  (side) => tell(side, "go")
)

conversation("refuses goals it can't keep", {}, async (side) => [
  await setGoal(side, { objective: "  " }),
  await setGoal(side, { objective: "Win", status: "paused" }),
  await setGoal(side, { objective: "Win", tokenBudget: 0 }),
  await setGoal(side, { objective: "Win", tokenBudget: 1.5 }),
  await setGoal(side, { tokenBudget: 5 }),
  await setGoal(side, { status: "paused" }),
  await setGoal(side, { status: "active" }),
  await setGoal(side, { status: "complete" }),
  await setGoal(side, {}),
  await tell(side, "hello")
])

const working = [say("Working"), until("session/cancel"), { stop: "cancelled" }]

conversation(
  "starts, pauses, resumes and clears a goal",
  {
    turns: {
      "/goal Win": working,
      "/goal resume": slowly([
        say("Back"),
        goal("active", { tokens_used: 9 }),
        { stop: "end_turn" }
      ])
    }
  },
  async (side) => {
    const started = await setGoal(side, { objective: " Win " })
    await side.untilEvent("the work", hasText("Working"))
    const paused = await setGoal(side, { status: "paused" })
    const resumed = await setGoal(side, { status: "active" })
    await side.untilEvent("the end of the second turn", isEnd, 2)
    await side.untilQuiet()
    const again = await setGoal(side, { status: "paused" })
    const cleared = await side.ask(side.agents.clearGoal("session-1"))
    return [started, paused, resumed, again, cleared, await setGoal(side, { status: "active" })]
  }
)

conversation(
  "replaces a goal with a budget",
  {
    turns: {
      "/goal Win": working,
      "/goal Lose --budget 500": [say("Trying"), { stop: "end_turn" }]
    }
  },
  async (side) => {
    const first = await setGoal(side, { objective: "Win", status: "active" })
    await side.untilEvent("the work", hasText("Working"))
    const second = await setGoal(side, { objective: "Lose", tokenBudget: 500 })
    await side.untilEvent("the end of the second turn", isEnd, 2)
    return [first, second]
  }
)

conversation(
  "says why a goal's turn failed",
  {
    turns: {
      "/goal Win": slowly([
        {
          notify: "_x.ai/session_notification",
          params: {
            sessionId: "session-1",
            update: { sessionUpdate: "retry_state", type: "failed", error_type: "auth" }
          }
        },
        { fail: { code: -32603, message: "Internal error" } }
      ]),
      "/goal clear": [{ fail: { code: -32603, message: "Internal error: No goal" } }]
    }
  },
  async (side) => {
    const started = await setGoal(side, { objective: "Win" })
    await side.untilEvent("the end", isEnd)
    return [started, await side.ask(side.agents.clearGoal("session-1"))]
  }
)

const models = {
  currentModelId: "grok-4",
  availableModels: [
    {
      modelId: "grok-4",
      name: "Grok 4",
      description: "Clever",
      _meta: {
        supportsReasoningEffort: true,
        reasoningEffort: "HIGH",
        reasoningEfforts: [
          { id: "quick", value: "low", label: "Low effort", description: "Fast" },
          { value: "high", label: "Effort", default: true },
          "max",
          "odd",
          3
        ]
      }
    },
    { modelId: "grok-old", name: 4, meta: { supportsReasoningEffort: true } },
    { modelId: "grok-plain" },
    { name: "No id" }
  ]
}
const pick = (side, id, value) => side.ask(side.agents.setConfigOption("session-1", id, value))
const picked = (model) => ({ result: { _meta: { model } } })

conversation(
  "offers its own models and efforts",
  {
    session: { models },
    responses: {
      "session/set_model": [
        picked({ Ok: "grok-4" }),
        picked({ Ok: "grok-old" }),
        { result: {} },
        picked({ Err: "Not allowed" }),
        picked({ Err: { code: 3 } }),
        { error: { code: -32602, message: "Unknown model" } }
      ]
    }
  },
  async (side) => [
    await pick(side, "reasoning_effort", "quick"),
    await pick(side, "model", "grok-old"),
    await pick(side, "reasoning_effort", "medium"),
    await pick(side, "reasoning_effort", "nonsense"),
    await pick(side, "model", "grok-4"),
    await pick(side, "model", "grok-4"),
    await pick(side, "model", "grok-4"),
    await pick(side, "other", "x"),
    side.agents.loadedAgentSessions()
  ]
)

const selected = {
  _meta: {
    "x.ai/sessionConfig": {
      options: [{ category: "mode", id: "quick", selected: true }]
    }
  }
}

for (const [name, session] of Object.entries({
  "its own models": { models, ...selected },
  "the usual settings": { models, configOptions, modes },
  "nothing at all": {},
  "models it can't read": { models: { currentModelId: "x", availableModels: [{}] } }
})) {
  same(`describes itself with ${name}`, { session }, (side) =>
    side.ask(side.agents.inspectHarness("grok-build", side.folder))
  )
}

const external = [{ id: "cached", name: "Cached", _meta: { external_provider: true } }]
const usage = (config, more = {}) => ({ result: { config, ...more } })
const reports = {
  weekly: usage(
    {
      creditUsagePercent: 25.5,
      currentPeriod: { type: "USAGE_PERIOD_WEEKLY", end: "2026-05-01T10:00:00Z" },
      prepaidBalance: { val: 1234 }
    },
    { subscriptionTier: "SuperGrok" }
  ),
  monthly: usage(
    {
      monthlyLimit: { val: 200 },
      used: { val: 500 },
      currentPeriod: { type: "USAGE_PERIOD_MONTHLY" },
      billingPeriodEnd: "2026-06-01"
    },
    { subscription_tier: "Free" }
  ),
  nothing: usage({ monthlyLimit: {}, used: {}, prepaidBalance: {} }),
  odd: { result: { config: "none" } }
}
const billing = "_x.ai/billing"

for (const [name, report] of Object.entries(reports)) {
  same(`reads its ${name} usage`, { responses: { [billing]: report } }, (side) =>
    side.ask(side.agents.readHarnessUsageLimits("grok-build", side.folder))
  )
}

const refused = { error: { code: -32000, message: "Authentication required" } }

same(
  "signs in to read its usage",
  {
    hello: { authMethods: external },
    responses: { [billing]: [refused, reports.weekly] }
  },
  (side) => side.ask(side.agents.readHarnessUsageLimits("grok-build", side.folder))
)

same("explains when its usage can't be read", { responses: { [billing]: refused } }, (side) =>
  side.ask(side.agents.readHarnessUsageLimits("grok-build", side.folder))
)

void play("gives Grok goals, models and usage")

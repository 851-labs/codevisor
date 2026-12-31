import { base, done, endless, interruptible, isRunning } from "./codex-scripts.mjs"
import { gateway, isEnd, scenariosFor } from "./scenarios.mjs"

const { same, open, say, conversation, play } = scenariosFor("codex", base, "thread-1")

const account = {
  id: "work",
  profileKind: "managed",
  env: { CODEX_HOME: "/nowhere" },
  unsetEnv: ["HIDDEN"]
}

same("starts a chat with an account and a tool gateway", {}, async (side) => [
  await side.ask(side.agents.createAgentSession("codex", side.folder, side.sink, account, gateway)),
  await say(side, "hello"),
  side.agents.loadedAgentSessions()
])

conversation("steers and stops a running turn", interruptible, async (side) => {
  const idle = await side.ask(side.agents.steer("thread-1", { text: "too early" }))
  const said = say(side, "long")
  await side.untilEvent("the command", isRunning)
  const steered = await side.ask(side.agents.steer("thread-1", { text: "faster" }))
  const stopped = await side.ask(side.agents.cancel("thread-1"))
  return [
    idle,
    steered,
    stopped,
    await said,
    await side.ask(side.agents.cancel("thread-1")),
    await say(side, "next")
  ]
})

conversation(
  "pauses for an update and carries on",
  { turns: { long: endless, "": [done()] } },
  async (side) => {
    const { agents } = side
    const said = say(side, "long")
    await side.untilEvent("the command", isRunning)
    const paused = await side.ask(agents.pauseForRestart("thread-1"))
    const outcomes = [paused, await said, agents.loadedAgentSessions()]
    const resumeInterruptedTurn = {
      modeId: "agent",
      notice: "Codevisor updated",
      stoppedTasks: ["npm test"]
    }
    const load = (options) =>
      side.ask(
        agents.loadAgentSession(
          "codex",
          "thread-1",
          side.folder,
          side.sink,
          undefined,
          undefined,
          options
        )
      )
    outcomes.push(await load({ resumeInterruptedTurn }))
    await side.untilEvent("the resumed turn to end", isEnd, 2)
    outcomes.push(await load({}), agents.loadedAgentSessions())
    outcomes.push(
      await side.ask(agents.closeAgentSession("thread-1")),
      agents.loadedAgentSessions()
    )
    outcomes.push(await say(side, "gone"), await side.ask(agents.cancel("thread-1")))
    return outcomes
  }
)

conversation("closes a chat while it works", { turns: { long: endless } }, async (side) => {
  const said = say(side, "long")
  await side.untilEvent("the command", isRunning)
  return [await side.ask(side.agents.closeAgentSession("thread-1")), await said]
})

same("keeps bots out of plan mode and goals", { turns: { "": [done()] } }, async (side) => {
  const { agents } = side
  return [
    await open(side, { bot: true }),
    await side.ask(agents.setMode("thread-1", "plan")),
    await side.ask(agents.setMode("thread-1", "agent")),
    await side.ask(agents.setGoal("thread-1", { objective: "x" })),
    await say(side, "/compact")
  ]
})

same("forks a chat", {}, async (side) => [
  await open(side, { forkFrom: "thread-0" }),
  side.agents.loadedAgentSessions()
])

const load = (side) =>
  side.ask(side.agents.loadAgentSession("codex", "old-1", side.folder, side.sink))
same("loads an earlier chat", { threadName: "Old one" }, load)
same(
  "says when an earlier chat is gone",
  {
    responses: {
      "thread/resume": { error: { code: 1, message: "No rollout found for thread id old-1" } }
    }
  },
  load
)
same(
  "reports a chat that can't load",
  {
    responses: { "thread/resume": { error: { code: 1, message: "corrupt" } } }
  },
  load
)
same(
  "reports a chat that can't start",
  { responses: { initialize: { error: { code: 5 } } } },
  (side) => open(side)
)
same("needs a thread id", { responses: { "thread/start": { result: {} } } }, (side) => open(side))

const inspect = (side, selections) =>
  side.ask(side.agents.inspectHarness("codex", side.folder, undefined, selections))
same("inspects Codex", {}, (side) => inspect(side))
same("inspects Codex with earlier choices", {}, (side) =>
  inspect(side, { speed: "fast", model: "gpt-a", effort: "nope", wild: "x" })
)
same("fails an inspection without models", { models: [] }, (side) => inspect(side))
same("starts without models", { models: [] }, (side) => open(side))

const limits = {
  rateLimits: { planType: "plus", primary: { usedPercent: 40, windowDurationMins: 1440 } }
}
same(
  "reads account limits",
  { responses: { "account/rateLimits/read": { result: limits } } },
  (side) => side.ask(side.agents.readHarnessUsageLimits("codex", side.folder))
)
same(
  "explains missing account limits",
  { responses: { "account/rateLimits/read": { error: { code: 1, message: "offline" } } } },
  (side) => side.ask(side.agents.readHarnessUsageLimits("codex", side.folder))
)

const tokens = (count) => ({
  ...account,
  oauth: {
    token: (rejected) => {
      count.asked += 1
      const accessToken = rejected === undefined ? `token-${Math.min(count.asked, 2)}` : "token-new"
      return Promise.resolve({ accessToken, accountId: "acct", planType: "pro" })
    }
  }
})
const refresh = { ask: "account/chatgptAuthTokens/refresh", params: { previousAccountId: "acct" } }
const stranger = {
  ask: "account/chatgptAuthTokens/refresh",
  params: { previousAccountId: "someone" }
}
same(
  "signs in with a shared account",
  { turns: { "": [refresh, stranger, done()] } },
  async (side) => {
    const signedIn = tokens({ asked: 0 })
    return [
      await side.ask(side.agents.createAgentSession("codex", side.folder, side.sink, signedIn)),
      await say(side, "hi")
    ]
  }
)

same("answers what Codex can't do", {}, async (side) => {
  const { agents } = side
  const option = { id: "model", options: [{ name: "A", value: "a" }] }
  return [
    await side.ask(agents.probeHarnessAuth("codex")),
    await side.ask(agents.authenticateHarness("codex", "x")),
    await side.ask(agents.logoutHarness("codex")),
    await side.ask(agents.placeConfigValue("codex", option, "a")),
    await side.ask(agents.placeConfigValue("codex", option, "b")),
    await open(side),
    await side.ask(agents.interruptStep("thread-1")),
    await side.ask(agents.withdrawSteer("thread-1", "s")),
    await side.ask(agents.stopTask("thread-1", "t")),
    await side.ask(agents.readTaskOutput("thread-1", "t", 5)),
    await side.ask(agents.readSessionContext("thread-1"))
  ]
})

void play("Codex chats")

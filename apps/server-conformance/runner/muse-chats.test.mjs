import {
  base,
  begun,
  completes,
  ends,
  says,
  starts,
  tell,
  turn,
  until,
  untilSaid
} from "./muse-scripts.mjs"
import { gateway, isEnd, scenariosFor, sleepAWhile } from "./scenarios.mjs"

const { same, open, say, conversation, play } = scenariosFor("muse-code", base, "muse-1")

const account = { id: "work", profileKind: "managed", env: { MINE: "yes" }, unsetEnv: ["HIDDEN"] }

same("starts a chat with an account and a tool gateway", {}, async (side) => [
  await side.ask(
    side.agents.createAgentSession("muse-code", side.folder, side.sink, account, gateway)
  ),
  await say(side, "hello"),
  side.agents.loadedAgentSessions()
])

const load = (side, withGateway) =>
  side.ask(
    side.agents.loadAgentSession(
      "muse-code",
      "muse-1",
      side.folder,
      side.sink,
      undefined,
      withGateway ? gateway : undefined
    )
  )

same("loads a chat", { session: { modelId: "glow" } }, async (side) => [
  await load(side, true),
  await load(side, true),
  await say(side, "hello")
])

const refusal = (message, more = {}) => ({ error: { code: -32000, message, ...more } })

same(
  "loads a chat whose tools were set up differently",
  {
    responses: {
      "session/resume": [refusal("invalid: configuration_conflict"), {}],
      "session/setApprovalMode": refusal("No")
    }
  },
  (side) => load(side, true)
)

same(
  "can't load a chat that is gone",
  { responses: { "session/resume": refusal("Session not found") } },
  (side) => load(side)
)

conversation(
  "reports what Muse streams",
  {
    turns: {
      "": turn(
        says("One "),
        says(""),
        says("two"),
        completes("agentMessage", "m1", { text: "One two three" }),
        completes("agentMessage", "m2", { text: "Whole" }),
        completes("agentMessage", "m2", { text: "Whole", revision: 0 }),
        completes("agentMessage", "m1", { text: "Something else" }),
        completes("agentMessage", "m3"),
        tell("item/delta", { itemId: "r1", field: "summary.0", delta: "Hmm" }),
        completes("reasoning", "r1", { summary: ["Hmm"] }),
        completes("reasoning", "r2", { summary: ["One", "Two"], text: "raw" }),
        completes("reasoning", "r3", { text: "raw" }),
        completes("reasoning", "r4"),
        tell("item/delta", { itemId: "m1" }),
        tell("item/delta", { delta: "lost" }),
        tell("item/delta", { itemId: "m4", delta: "no field" }),
        tell("item/delta", { itemId: "m4", field: "odd", delta: "x" }),
        starts("mystery", "x1"),
        tell("item/started", { item: { kind: "agentMessage" } }),
        tell("session/nameChanged", { name: "A better name" }),
        tell("session/nameChanged", { name: "" }),
        tell("session/todoListChanged", {
          items: [
            { status: "pending", text: "Later" },
            { status: "inProgress", text: "Now" },
            { status: "completed", text: "Done" },
            { status: "odd", text: "?" },
            { status: "pending", text: "" }
          ]
        }),
        tell("session/todoListChanged"),
        tell("session/tokenUsage", {
          totalTokens: 50,
          usage: { cachedTokens: 5, reasoningTokens: 7 },
          cumulative: { promptTokens: 100, outputTokens: 20, totalTokens: 120 }
        }),
        tell("session/tokenUsage", { usage: { cacheReadTokens: 9, cachedTokens: 5 } }),
        tell("session/contextUsage", { usedTokens: 1000, windowTokens: 200000 }),
        tell("unheard/of"),
        { notify: "item/delta", params: { sessionId: "other", itemId: "m9", delta: "not ours" } }
      )
    }
  },
  (side) => say(side, "hello")
)

const failures = {
  cancelled: { terminal: "cancelled" },
  "signed out": { terminal: "failed", error: { kind: "authRequired", message: "No" } },
  "out of quota": {
    terminal: "failed",
    error: { message: "Weekly limit reached", quota: { resetsAtMs: 1_790_000_000_000 } }
  },
  "out of quota for good": { terminal: "failed", error: { message: "Done", quota: {} } },
  overloaded: { terminal: "failed", error: { message: "Busy", retryable: true } },
  "failed for a reason": { terminal: "failed", reason: "It broke" },
  "failed quietly": { terminal: "failed" },
  odd: { terminal: "success" }
}

for (const [name, more] of Object.entries(failures)) {
  conversation(`ends a turn that is ${name}`, { turns: { "": [begun, ends(more)] } }, (side) =>
    say(side, "hello")
  )
}

for (const [name, more] of Object.entries({
  "is refused": refusal("Out of order"),
  "needs a sign-in": refusal("Who?", { data: { kind: "authRequired" } })
})) {
  conversation(
    `reports a message that ${name}`,
    { responses: { "turn/start": [more, {}] } },
    async (side) => [await say(side, "hello"), await say(side, "again")]
  )
}

conversation(
  "ignores the end of other turns",
  {
    turns: {
      "": [
        begun,
        tell("turn/completed", { turnId: "other" }),
        tell("turn/foregroundCompleted", { turnId: "other" }),
        says("Still here"),
        tell("turn/unqueued", { turnId: "$command" })
      ]
    }
  },
  (side) => say(side, "hello")
)

conversation(
  "shows turns Muse starts itself",
  {
    turns: {
      "": [
        ...turn(says("Hello")),
        { wait: 100 },
        tell("turn/started", { turnId: "own" }),
        says("By the way", "m5"),
        tell("turn/started", { turnId: "again" }),
        tell("turn/completed", { turnId: "own" })
      ]
    }
  },
  async (side) => {
    const said = await say(side, "hello")
    await side.untilEvent("both end", isEnd, 2)
    return said
  }
)

conversation(
  "ends Muse's own turn when the user speaks",
  {
    turns: {
      first: [
        ...turn(),
        { wait: 100 },
        tell("turn/started", { turnId: "own" }),
        says("By the way")
      ],
      second: turn(says("Yes?", "m2"))
    }
  },
  async (side) => {
    const first = await say(side, "first")
    await untilSaid(side, "By the way")
    return [first, await say(side, "second")]
  }
)

const steer = (side, text) => side.ask(side.agents.steer("muse-1", { text }))

conversation(
  "takes a message while it works",
  {
    turns: { "": [begun, says("Working"), until("turn/steer"), { wait: 50 }, says("Ok"), ends()] }
  },
  async (side) => {
    const said = say(side, "hello")
    await untilSaid(side, "Working")
    return [await steer(side, "also this"), await said, await steer(side, "too late")]
  }
)

for (const [name, response] of Object.entries({
  "refuses it": refusal("No"),
  "starts another turn": { result: { turnId: "other" } }
})) {
  conversation(
    `says so when Muse ${name}`,
    {
      responses: { "turn/steer": response },
      turns: { "": [begun, says("Working"), until("turn/steer"), { wait: 50 }, ends()] }
    },
    async (side) => {
      const said = say(side, "hello")
      await untilSaid(side, "Working")
      return [await steer(side, "also this"), await said]
    }
  )
}

conversation(
  "doesn't take a message once it has answered",
  {
    turns: {
      "": [
        begun,
        tell("turn/foregroundCompleted", { turnId: "$command" }),
        says("Answered"),
        { wait: 300 },
        ends()
      ]
    }
  },
  async (side) => {
    const said = say(side, "hello")
    await untilSaid(side, "Answered")
    return [await steer(side, "also this"), await said]
  }
)

const cancel = (side) => side.ask(side.agents.cancel("muse-1"))
const working = [begun, says("Working"), until("turn/interrupt"), ends({ terminal: "cancelled" })]

conversation("stops a turn", { turns: { "": working } }, async (side) => {
  const idle = await cancel(side)
  const said = say(side, "hello")
  await untilSaid(side, "Working")
  return [idle, await cancel(side), await said]
})

conversation(
  "reports when Muse won't stop",
  {
    responses: { "turn/interrupt": refusal("Can't stop now") },
    turns: { "": [begun, says("Working"), until("turn/interrupt"), { wait: 50 }, ends()] }
  },
  async (side) => {
    const said = say(side, "hello")
    await untilSaid(side, "Working")
    return [await cancel(side), await said]
  }
)

const attachments = {
  attachments: [
    {
      id: "a",
      kind: "image",
      name: "a.png",
      path: "/a.png",
      mimeType: "image/png",
      sizeBytes: 2,
      inline: { mimeType: "image/png", data: Buffer.from("hi") }
    },
    { id: "b", kind: "file", name: "b.txt", path: "/b.txt", mimeType: "text/plain", sizeBytes: 3 }
  ]
}

const skills = {
  skills: [
    { selector: "tidy", displayName: "Tidy up", description: " Tidies ", source: "user" },
    { selector: "brew", description: " ", source: "moon" },
    { selector: "" }
  ]
}

conversation("sends attachments and skills", skills, async (side) => [
  await say(side, "look", attachments),
  await say(side, "", attachments),
  await say(side, "/tidy  the kitchen\nplease "),
  await say(side, "/brew"),
  await say(side, "/unknown thing"),
  await say(side, "")
])

for (const [name, moves] of Object.entries({
  crashes: [begun, says("Working"), { wait: 50 }, { stderr: "It fell over\n" }, { exit: 1 }],
  "is taken over": [begun, says("Working"), { wait: 50 }, { exit: 4 }],
  "loses its sign-in": [begun, says("Working"), { wait: 50 }, { exit: 3 }]
})) {
  conversation(`reports when Muse ${name}`, { turns: { "": moves } }, async (side) => {
    const said = await say(side, "hello")
    await sleepAWhile()
    return [said, await steer(side, "hm"), await say(side, "again"), await cancel(side)]
  })
}

conversation("closes a working chat", { turns: { "": [begun, says("Working")] } }, async (side) => {
  const said = say(side, "hello")
  await untilSaid(side, "Working")
  return [await side.ask(side.agents.closeAgentSession("muse-1")), await said]
})

for (const [name, script] of Object.entries({
  "without models": { responses: { "model/list": refusal("No") } },
  "without skills": { responses: { "skill/list": refusal("No") } },
  "from an old version": {
    hello: { serverInfo: { version: "1.3.9-beta" } },
    unlogged: ["initialized"]
  },
  "from a newer version": { hello: { serverInfo: { version: "2" }, schema: {} } },
  "from an unknown version": { hello: { serverInfo: {} }, unlogged: ["initialized"] },
  "without a session": { responses: { "session/start": { result: {} } } },
  "Muse refuses": { responses: { "session/start": refusal("No room") } },
  "that crashes": {
    responses: { initialize: { before: [{ stderr: "It fell over\n" }, { exit: 1 }] } }
  },
  "in a build without a host": { responses: { initialize: { before: [{ exit: 5 }] } } }
})) {
  same(`opens a chat ${name}`, script, (side) => open(side))
}

void play("Muse chats")

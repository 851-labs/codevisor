import {
  cancelled,
  configOptions,
  hasText,
  modes,
  say,
  think,
  tool,
  toolUpdate,
  until
} from "./acp-scripts.mjs"
import { gateway, scenariosFor } from "./scenarios.mjs"

const harness = "goose"
const base = { turns: { "": [say("Hello"), { stop: "end_turn" }] } }
const { same, open, say: tell, conversation, play } = scenariosFor(harness, base, "session-1")

const account = { id: "work", profileKind: "managed", env: { MINE: "yes" }, unsetEnv: ["HIDDEN"] }
const usage = {
  inputTokens: 12,
  outputTokens: 5,
  totalTokens: 17,
  cachedReadTokens: 3,
  thoughtTokens: 2
}

const load = (side, options) =>
  side.ask(
    side.agents.loadAgentSession(
      harness,
      "session-1",
      side.folder,
      side.sink,
      account,
      gateway,
      options
    )
  )

same("starts a chat with an account and a tool gateway", {}, async (side) => [
  await side.ask(side.agents.createAgentSession(harness, side.folder, side.sink, account, gateway)),
  await tell(side, "hello"),
  side.agents.loadedAgentSessions()
])

same(
  "describes a loaded chat and leaves out its replayed history",
  {
    hello: { agentCapabilities: { loadSession: true } },
    session: { modes, configOptions },
    responses: { "session/load": { before: [say("Old news"), tool("old")] } }
  },
  async (side) => [
    await load(side),
    await tell(side, "hello"),
    await load(side),
    side.agents.loadedAgentSessions()
  ]
)

conversation(
  "reports everything an agent streams",
  {
    session: { modes, configOptions },
    turns: {
      "": [
        {
          update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hello" } }
        },
        think("Hmm"),
        say("One", { messageId: "m1" }),
        say("", { messageId: null }),
        {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "image", data: "AA==", mimeType: "image/png" }
          }
        },
        tool("t1", {
          kind: "execute",
          status: "pending",
          rawInput: { command: "ls" },
          locations: [{ path: "/a", line: 3 }, { path: 4 }]
        }),
        toolUpdate("t1", {
          status: "completed",
          rawOutput: "done",
          content: [
            { type: "content", content: { type: "text", text: "done" } },
            { type: "diff", path: "/a.txt", oldText: "a\nb\n", newText: "a\nc\nd\n" },
            { type: "diff", path: "/new.txt", newText: "x\n" },
            { type: "terminal", terminalId: "term" },
            { type: "wrong" }
          ]
        }),
        toolUpdate("t1", { kind: "nonsense", status: null, title: null }),
        {
          update: {
            sessionUpdate: "plan",
            entries: [{ content: "Do it", priority: "high", status: "pending" }, { content: "No" }]
          }
        },
        {
          update: {
            sessionUpdate: "plan_update",
            plan: { type: "markdown", id: "p", content: "# Plan" }
          }
        },
        { update: { sessionUpdate: "plan_removed", id: "p" } },
        { update: { sessionUpdate: "current_mode_update", currentModeId: "plan" } },
        { update: { sessionUpdate: "config_option_update", configOptions } },
        { update: { sessionUpdate: "session_info_update", title: "A title", updatedAt: null } },
        {
          update: {
            sessionUpdate: "usage_update",
            used: 10,
            size: 100,
            cost: { amount: 0.5, currency: "USD" }
          }
        },
        { update: { sessionUpdate: "usage_update", used: "10", size: 100 } },
        { update: { sessionUpdate: "something_new", value: 1 } },
        { update: { sessionUpdate: "agent_message_chunk" } },
        {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "elsewhere" }
          },
          session: "other"
        },
        { notify: "unknown/notice", params: { a: 1 } },
        { raw: "not json\n\n" },
        say("Two"),
        { stop: "end_turn", result: { usage } }
      ]
    }
  },
  (side) => tell(side, "hello")
)

conversation(
  "sends attachments the way the agent can take them",
  { hello: { agentCapabilities: { promptCapabilities: { image: true } } } },
  async (side) => {
    const attachments = [
      {
        name: "a b.png",
        mimeType: "image/png",
        kind: "image",
        sizeBytes: 3,
        path: "/tmp/a b#é.png",
        inline: { mimeType: "image/png", data: "AAAA" }
      },
      {
        name: "notes.txt",
        mimeType: "text/plain",
        kind: "file",
        sizeBytes: 9,
        path: "/tmp/x/../notes.txt"
      }
    ]
    return [await tell(side, "look", { attachments }), await tell(side, "", { attachments })]
  }
)

conversation("leaves images out for an agent that can't see", {}, (side) =>
  tell(side, "look", {
    attachments: [
      {
        name: "a.png",
        mimeType: "image/png",
        kind: "image",
        sizeBytes: 3,
        path: "/a.png",
        inline: { mimeType: "image/png", data: "AAAA" }
      }
    ]
  })
)

conversation(
  "stops a running turn and carries on",
  { turns: { long: [say("Working"), ...cancelled], "": base.turns[""] } },
  async (side) => {
    const said = tell(side, "long")
    await side.untilEvent("the work", hasText("Working"))
    const stopped = await side.ask(side.agents.cancel("session-1"))
    return [stopped, await said, await tell(side, "next")]
  }
)

conversation(
  "pauses for an update",
  {
    hello: { agentCapabilities: { loadSession: true } },
    turns: { long: [say("Working"), ...cancelled] }
  },
  async (side) => {
    const said = tell(side, "long")
    await side.untilEvent("the work", hasText("Working"))
    return [
      await side.ask(side.agents.pauseForRestart("session-1")),
      await said,
      side.agents.loadedAgentSessions()
    ]
  }
)

const steerable = (response) => ({
  hello: { _meta: { steering: { supported: true } } },
  turns: { long: [say("Working"), until("done"), { stop: "end_turn" }], "": base.turns[""] },
  responses: { "_session/steering": response }
})

for (const [name, response] of Object.entries({
  "is taken": { result: { outcome: "injected" } },
  "starts a turn": { result: { outcome: "startedNewTurn" } },
  "is not wanted": { result: { outcome: "promptRequired" } },
  "is refused": { error: { code: -32603, message: "No" } }
})) {
  conversation(`steers a running turn when it ${name}`, steerable(response), async (side) => {
    const idle = await side.ask(side.agents.steer("session-1", { text: "too early" }))
    const said = tell(side, "long")
    await side.untilEvent("the work", hasText("Working"))
    const steered = await side.ask(side.agents.steer("session-1", { text: "faster" }))
    await side.ask(side.agents.cancel("session-1"))
    await side.untilAsked("session/cancel")
    await side.ask(side.agents.closeAgentSession("session-1"))
    return [idle, steered, await said]
  })
}

conversation("doesn't steer an agent that can't be steered", {}, async (side) => [
  await side.ask(side.agents.steer("session-1", { text: "faster" })),
  await side.ask(side.agents.setGoal("session-1", { objective: "Win" })),
  await side.ask(side.agents.clearGoal("session-1")),
  await tell(side, "hello")
])

conversation(
  "changes the mode and the options",
  {
    session: { modes, configOptions },
    responses: {
      "session/set_config_option": [
        { result: { configOptions } },
        { error: { code: -32602, message: "Unknown option" } }
      ],
      "session/set_mode": [{ result: {} }, { error: { code: -32603, message: "No such mode" } }]
    }
  },
  async (side) => [
    await side.ask(side.agents.setMode("session-1", "plan")),
    await side.ask(side.agents.setMode("session-1", "nowhere")),
    await side.ask(side.agents.setConfigOption("session-1", "model", "b")),
    await side.ask(side.agents.setConfigOption("session-1", "nothing", "b")),
    await tell(side, "hello")
  ]
)

same("closes a chat and forgets it", {}, async (side) => [
  await open(side),
  await side.ask(side.agents.closeAgentSession("session-1")),
  await tell(side, "hello"),
  side.agents.loadedAgentSessions()
])

void play("chats with a plain agent")

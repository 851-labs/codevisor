import { gateway, isEnd, isQuestion, questionId, scenariosFor, sleepAWhile } from "./scenarios.mjs"

const event = (type, more = {}) => ({ event: { type, ...more } })
const settled = event("agent_settled")
const streamed = (type, more = {}) =>
  event("message_update", { assistantMessageEvent: { type, ...more } })
const began = (timestamp = 100) =>
  event("message_start", { message: { role: "assistant", timestamp } })
const ended = (more = {}) =>
  event("message_end", {
    message: {
      role: "assistant",
      usage: { input: 10, cacheRead: 5, output: 3, reasoning: 1, totalTokens: 18 },
      stopReason: "stop",
      ...more
    }
  })
const say = (delta, contentIndex = 0) => streamed("text_delta", { delta, contentIndex })
const until = (name) => ({ until: name })

const base = { turns: { "": [began(), say("Hello"), ended(), settled] } }
const { same, open, say: tell, conversation, play } = scenariosFor("pi", base, "pi-1")

const account = { id: "work", profileKind: "managed", env: { MINE: "yes" }, unsetEnv: ["HIDDEN"] }
const hasText = (text) => (seen) => seen.payload?.content?.text === text

same("starts a chat with an account and a tool gateway", {}, async (side) => [
  await side.ask(side.agents.createAgentSession("pi", side.folder, side.sink, account, gateway)),
  await tell(side, "hello"),
  side.agents.loadedAgentSessions()
])

const load = (side, options) =>
  side.ask(
    side.agents.loadAgentSession(
      "pi",
      "pi-1",
      side.folder,
      side.sink,
      undefined,
      undefined,
      options
    )
  )

same("loads a chat and describes it", { help: "nothing to trust" }, async (side) => [
  await load(side),
  await load(side),
  await tell(side, "hello")
])

same("copies a chat", {}, async (side) => [
  await open(side, { forkFrom: "earlier" }),
  await tell(side, "hello")
])

const tool = (name, args, result, more = {}) => [
  event("tool_execution_start", { toolCallId: name, toolName: name, args }),
  event("tool_execution_end", { toolCallId: name, toolName: name, result, isError: false, ...more })
]
const textResult = (text, more = {}) => ({ content: [{ type: "text", text }], ...more })
const patch = "--- a/notes.txt\n+++ b/notes.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n"

conversation(
  "reports everything Pi streams",
  {
    turns: {
      "": [
        event("agent_start"),
        event("message_start", { message: { role: "user" } }),
        began(),
        streamed("thinking_start"),
        streamed("thinking_delta", { delta: "Hmm" }),
        streamed("thinking_delta", { delta: "" }),
        say("One"),
        say("", 1),
        say("Two", 2),
        streamed("unheard_of"),
        streamed("toolcall_start", { id: "t1", toolName: "bash" }),
        streamed("toolcall_start", {}),
        streamed("toolcall_end", {
          toolCall: { id: "t1", name: "bash", arguments: { command: "wc -l notes.txt" } }
        }),
        streamed("toolcall_end", { toolCall: {} }),
        ended(),
        event("tool_execution_start", {
          toolCallId: "t1",
          toolName: "bash",
          args: { command: "wc -l notes.txt" }
        }),
        event("tool_execution_update", { toolCallId: "t1", partialResult: { content: [] } }),
        event("tool_execution_update", {
          toolCallId: "t1",
          partialResult: textResult("2 notes", { more: 1 })
        }),
        event("tool_execution_end", {
          toolCallId: "t1",
          toolName: "bash",
          result: textResult("2 notes.txt\n", { structuredContent: { output: "2", exit_code: 0 } }),
          isError: false
        }),
        ...tool("edit", { path: "notes.txt" }, textResult("Replaced", { details: { patch } })),
        ...tool("write", { path: "a.txt", content: "one\ntwo\n" }, textResult("Wrote")),
        ...tool("read", { path: "a.txt" }, {}),
        ...tool("grep", { pattern: "one" }, textResult("Oops"), { isError: true }),
        ...tool("custom", {}, { details: null }),
        event("tool_execution_end", { toolCallId: "late", toolName: "ls", result: {} }),
        event("session_info_changed", { name: "A title" }),
        event("session_info_changed", {}),
        event("compaction_start"),
        event("compaction_end"),
        event("compaction_start"),
        event("compaction_end", { aborted: true }),
        event("thinking_level_changed", { level: "high" }),
        event("thinking_level_changed", {}),
        began(200),
        say("Done"),
        ended({ usage: { input: 1, totalTokens: 1.5 } }),
        { raw: "not json\n" },
        settled
      ]
    }
  },
  (side) => tell(side, "hello")
)

conversation("sends attachments and pictures", {}, async (side) => {
  const attachments = [
    {
      name: "a.png",
      mimeType: "image/png",
      kind: "image",
      sizeBytes: 3,
      path: "/tmp/a.png",
      inline: { mimeType: "image/png", data: "AAAA" }
    },
    { name: "b.png", mimeType: "image/png", kind: "image", sizeBytes: 9, path: "/tmp/b.png" },
    { name: "notes.txt", mimeType: "text/plain", kind: "file", sizeBytes: 9, path: "/tmp/n.txt" }
  ]
  return [await tell(side, "look", { attachments }), await tell(side, "", { attachments })]
})

const failures = {
  error: { stopReason: "error", errorMessage: "It broke" },
  silent: { stopReason: "error" },
  chatgpt: {
    stopReason: "error",
    errorMessage: "You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min."
  },
  codex: { stopReason: "error", errorMessage: "Codex error: the Usage Limit was reached" },
  opencode: { stopReason: "error", errorMessage: "GoUsageLimitError: retry in 2 hours" },
  credits: { stopReason: "error", errorMessage: "Your credit balance is too low" },
  length: { stopReason: "length", errorMessage: "ignored" }
}

conversation(
  "explains why a turn failed",
  {
    turns: Object.fromEntries(
      Object.entries(failures).map(([name, message]) => [name, [began(), ended(message), settled]])
    )
  },
  async (side) => {
    const outcomes = {}
    for (const name of Object.keys(failures)) outcomes[name] = await tell(side, name)
    return outcomes
  }
)

conversation(
  "ends a turn that is refused or already handled",
  {
    responses: {
      prompt: [{ error: "Not now" }, { error: null }, { data: { disposition: "handled" } }, {}]
    }
  },
  async (side) => [
    await tell(side, "one"),
    await tell(side, "two"),
    await tell(side, "three"),
    await tell(side, "four")
  ]
)

conversation(
  "shortens the chat",
  { responses: { compact: [{ data: {} }, { data: {} }, { error: "Nothing to compact" }] } },
  async (side) => [
    await tell(side, "/compact"),
    await tell(side, "/compact keep the names"),
    await tell(side, " /compact "),
    await tell(side, "/compacted")
  ]
)

const working = [began(), say("Working"), until("abort"), ended({ stopReason: "aborted" }), settled]

conversation(
  "stops a turn and carries on",
  { turns: { long: working, ...base.turns } },
  async (side) => {
    const said = tell(side, "long")
    await side.untilEvent("the work", hasText("Working"))
    return [await side.ask(side.agents.cancel("pi-1")), await said, await tell(side, "next")]
  }
)

conversation(
  "steers a turn",
  {
    turns: { long: working },
    responses: { prompt: [{}, { data: { disposition: "queued" } }, { data: {} }, { error: "No" }] }
  },
  async (side) => {
    const early = await side.ask(side.agents.steer("pi-1", { text: "early" }))
    const said = tell(side, "long")
    await side.untilEvent("the work", hasText("Working"))
    const steered = [
      await side.ask(side.agents.steer("pi-1", { text: "faster" })),
      await side.ask(side.agents.steer("pi-1", { text: "faster still" })),
      await side.ask(side.agents.steer("pi-1", { text: "faster yet" }))
    ]
    await side.ask(side.agents.cancel("pi-1"))
    return [early, steered, await said]
  }
)

conversation(
  "reports a turn Pi starts by itself",
  {
    responses: {
      prompt: {
        after: [{ wait: 80 }, event("agent_start"), began(), say("By myself"), ended(), settled]
      }
    }
  },
  async (side) => {
    const said = await tell(side, "hello")
    await side.untilEvent("the end of the second turn", isEnd, 2)
    return said
  }
)

const dialog = (id, method, more = {}) => event("extension_ui_request", { id, method, ...more })
const answered = (value) => ({ outcome: "answered", answers: { answer: { answers: [value] } } })
const dialogs = [
  dialog("d1", "select", { title: "Which?", options: ["Red", 3, "Blue"], message: "Pick one" }),
  until("extension_ui_response"),
  dialog("d2", "confirm", { title: "Sure?" }),
  until("extension_ui_response"),
  dialog("d3", "confirm"),
  until("extension_ui_response"),
  dialog("d4", "input", { prefill: "Me" }),
  until("extension_ui_response"),
  dialog("d5", "editor", { title: "Words" }),
  until("extension_ui_response"),
  dialog("d6", "select", { options: [] }),
  until("extension_ui_response"),
  dialog("d7", "input"),
  until("extension_ui_response"),
  dialog("d8", "notify"),
  dialog("d9", "input"),
  { wait: 40 },
  settled
]

conversation("asks the user", { turns: { "": dialogs } }, async (side) => {
  const said = tell(side, "go")
  const answer = (value) => (id) => side.agents.answerQuestion("pi-1", id, value)
  const reply = (value) => (id) => side.agents.replyToQuestion("pi-1", id, value)
  const outcomes = [await side.ask(side.agents.answerQuestion("pi-1", "gone", answered("x")))]
  const replies = [
    answer(answered("Blue")),
    answer(answered("Yes")),
    answer(answered("No")),
    answer(answered("Someone")),
    reply({ text: "Do it your way" }),
    reply({ text: "Do it your way" }),
    answer({ outcome: "cancelled" })
  ]
  for (const [at, act] of replies.entries()) {
    await side.untilEvent(`question ${at}`, isQuestion, at + 1)
    outcomes.push(await side.ask(act(questionId(side, at))))
  }
  return [...outcomes, await said]
})

same(
  "notices when Pi quits",
  { turns: { "": [began(), say("Working"), { stderr: "Error: out of memory\n" }, { exit: 1 }] } },
  async (side) => {
    const opened = await open(side)
    const said = await tell(side, "go")
    await sleepAWhile()
    return [opened, said]
  }
)

void play("chats with Pi")

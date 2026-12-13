import type { FileMetadata, PromptQueueItem, TranscriptItem } from "@codevisor/api"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { noPlatformWork } from "./apply-event.js"
import {
  ATTACHMENT_URL_ORIGIN,
  closedTexts,
  finalizeAssistantMessage,
  writeTextRewrites
} from "./assistant-messages.js"
import { applyChatBatch } from "./chat-batch.js"
import type { ChatStore, ChatWrites, OpenAssistantText } from "./chat-writes.js"
import { markdownCode, markdownFileReferences } from "./markdown-references.js"
import { settleSteeredPrompt } from "./steered-prompts.js"

interface Fake {
  transcript: Array<TranscriptItem>
  files: Map<string, FileMetadata>
  texts: Map<string, string>
  queue: Array<PromptQueueItem>
  open: Array<OpenAssistantText>
  appended: Array<{ kind: string; payload: Record<string, unknown> }>
  completed: Array<string>
  released: Array<string>
  marked: Array<ReadonlyArray<OpenAssistantText>>
}

const fake = (): Fake => ({
  transcript: [],
  files: new Map(),
  texts: new Map(),
  queue: [],
  open: [],
  appended: [],
  completed: [],
  released: [],
  marked: []
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const transcriptItem = (overrides: Partial<TranscriptItem>): TranscriptItem => ({
  id: "item",
  sessionId: "s",
  sequence: 0,
  role: "assistant",
  text: "",
  createdAt: "t",
  updatedAt: "t",
  isGenerating: false,
  hasDetails: false,
  revision: 1,
  ...overrides
})

const writesFor = (state: Fake): ChatWrites => ({
  append: (kind, payload) =>
    Effect.sync(() => {
      const record = isRecord(payload) ? payload : {}
      state.appended.push({ kind, payload: record })
      if (record.toolCallId === "u") state.open = []
    }),
  recentTranscript: (limit) => Effect.succeed(state.transcript.slice(-limit)),
  fileMetadata: (id) => Effect.succeed(state.files.get(id)),
  openAssistantTexts: Effect.sync(() => state.open),
  markTextCapturesPending: (texts) =>
    Effect.sync(() => {
      state.marked.push(texts)
    }),
  assistantText: (itemId, entryKey) => Effect.succeed(state.texts.get(`${itemId}/${entryKey}`)),
  titleFromHarness: (title) => Effect.succeed({ title }),
  usage: Effect.succeed(undefined),
  visiblePromptQueue: Effect.sync(() => state.queue),
  releaseSteeredPrompts: (id) =>
    Effect.sync(() => {
      state.released.push(id)
    }),
  takeSteeredPrompt: (id) => Effect.succeed(state.queue.find((item) => item.id === id)),
  completePrompt: (id) =>
    Effect.sync(() => {
      state.completed.push(id)
    })
})

const storeFor = (state: Fake): ChatStore => ({
  openAssistantTexts: Effect.sync(() => state.open),
  together: (write, alsoWrite) =>
    Effect.runPromise(Effect.tap(write(writesFor(state)), () => alsoWrite ?? Effect.void))
})

const file: FileMetadata = {
  id: "f1",
  name: "chart.png",
  mimeType: "image/png",
  sizeBytes: 3,
  sha256: "abc",
  kind: "image",
  createdAt: "t"
}

const attachment = {
  fileId: "f1",
  name: "chart.png",
  mimeType: "image/png",
  sizeBytes: 3,
  kind: "image" as const
}

describe("finishing an assistant reply", () => {
  it("attaches the files a streaming reply links to, and nothing when there are none", () => {
    const state = fake()
    state.files.set("f1", file)
    state.transcript = [
      transcriptItem({ role: "user", text: "draw" }),
      transcriptItem({
        text: `Here ![chart](${ATTACHMENT_URL_ORIGIN}f1) and [gone](${ATTACHMENT_URL_ORIGIN}missing)`,
        isGenerating: true,
        messageId: "m"
      })
    ]
    expect(Effect.runSync(finalizeAssistantMessage(writesFor(state), "server"))).toBe(true)
    expect(state.appended[0]?.payload).toMatchObject({
      sessionUpdate: "assistant_message_finalized",
      messageId: "m",
      attachments: [{ fileId: "f1", name: "chart.png" }]
    })

    const quiet = fake()
    quiet.transcript = [transcriptItem({ text: "plain", isGenerating: true })]
    expect(Effect.runSync(finalizeAssistantMessage(writesFor(quiet), "server"))).toBe(false)
    expect(Effect.runSync(finalizeAssistantMessage(writesFor(fake()), "server"))).toBe(false)
  })

  it("rewrites only texts that haven't changed since they were read", () => {
    const state = fake()
    const text = { itemId: "i", entryKey: "k", parentToolCallId: "" }
    state.texts.set("i/k", "old")
    Effect.runSync(
      writeTextRewrites(writesFor(state), "server", [
        {
          text,
          source: "old",
          markdown: "new f1",
          attachments: [attachment, { ...attachment, fileId: "x" }]
        },
        { text, source: "stale", markdown: "skipped", attachments: [] }
      ])
    )
    expect(state.appended).toHaveLength(1)
    expect(state.appended[0]?.payload).toMatchObject({ markdown: "new f1", entryKey: "k" })
    expect(closedTexts([text, { ...text, entryKey: "j" }], [text])).toEqual([
      { ...text, entryKey: "j" }
    ])
  })
})

describe("settling a steered prompt", () => {
  const item: PromptQueueItem = {
    id: "q",
    sessionId: "s",
    text: "steer",
    createdAt: "t",
    updatedAt: "t"
  }

  it("records an absorbed steer as the user's message and completes it", () => {
    const state = fake()
    state.queue = [item]
    Effect.runSync(
      settleSteeredPrompt(writesFor(state), "server", {
        id: "q",
        outcome: "absorbed",
        startsTurn: false
      })
    )
    expect(state.appended.map((event) => event.kind)).toEqual([
      "session.queue.updated",
      "session.output"
    ])
    expect(state.completed).toEqual(["q"])
  })

  it("releases a dropped steer back to the queue", () => {
    const state = fake()
    Effect.runSync(
      settleSteeredPrompt(writesFor(state), "server", {
        id: "q",
        outcome: "dropped",
        startsTurn: false
      })
    )
    expect(state.released).toEqual(["q"])
    expect(state.appended.map((event) => event.kind)).toEqual(["session.queue.updated"])
    Effect.runSync(
      settleSteeredPrompt(writesFor(state), "server", {
        id: "gone",
        outcome: "absorbed",
        startsTurn: false
      })
    )
    expect(state.completed).toEqual([])
  })
})

describe("the event step with a store that captures files", () => {
  it("marks texts that closed for capture, rewrites at turn end, and skips a hidden prompt's echoed title", async () => {
    const state = fake()
    const open = { itemId: "i", entryKey: "k", parentToolCallId: "" }
    state.open = [open]
    state.texts.set("i/k", "see ./a.png")
    state.transcript = [
      transcriptItem({ role: "user", text: "Summarise the logs please", origin: "event" })
    ]
    const closed: Array<ReadonlyArray<OpenAssistantText>> = []
    const errors: Array<string> = []
    const context = {
      store: storeFor(state),
      serverId: "server",
      sessionId: "s",
      platform: {
        ...noPlatformWork,
        textsClosed: async (_id: string, texts: ReadonlyArray<OpenAssistantText>) => {
          closed.push(texts)
        },
        textRewrites: async () => [
          { text: open, source: "see ./a.png", markdown: "see f1", attachments: [] }
        ],
        reportError: (message: string) => {
          errors.push(message)
        }
      }
    }
    let seq = 0
    const send = (kind: "session.output" | "session.updated", payload: unknown) =>
      applyChatBatch(
        context,
        {
          stored: () => Effect.succeed(seq),
          record: (_j, next) => Effect.sync(() => (seq = next))
        },
        { journal: "j", after: seq, events: [{ seq: seq + 1, kind, payload }] }
      )

    await send("session.output", {
      sessionUpdate: "tool_call",
      toolCallId: "t",
      status: "completed"
    })
    await send("session.output", {
      sessionUpdate: "tool_call",
      toolCallId: "u",
      status: "completed"
    })
    await send("session.updated", {
      sessionUpdate: "session_info_update",
      title: "Summarise the logs"
    })
    await send("session.updated", { sessionUpdate: "session_info_update", title: "Something else" })
    await send("session.updated", { turnId: "t", turnState: "ended", stopReason: "end_turn" })

    expect(closed).toEqual([[open]])
    expect(state.marked).toEqual([[open]])
    expect(state.appended.map((event) => event.payload.sessionUpdate ?? event.kind)).toEqual([
      "tool_call",
      "tool_call",
      "session.updated",
      "assistant_text_rewritten",
      "session.updated"
    ])
    expect(errors).toEqual([])
  })
})

describe("finding file links in markdown", () => {
  it("ignores links in code and escaped links", () => {
    const source =
      'a ![x](one.png)\n```\n[y](two.png)\n```\n`[z](three.png)` \\[w](four.png) [v](<five six.png> "t")\n    [u](seven.png)'
    expect(
      markdownFileReferences(source).map((reference) => [reference.target, reference.embedded])
    ).toEqual([
      ["one.png", true],
      ["five six.png", false]
    ])
    expect(markdownCode("``a `b` c`` and `open").inline.map((code) => code.content)).toEqual([
      "a `b` c"
    ])
    expect(markdownCode("~~~\ncode\n~~~ \nafter").mask.some(Boolean)).toBe(true)
  })
})

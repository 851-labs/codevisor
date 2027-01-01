import { decode, FileMetadata, type AttachmentRef } from "@codevisor/api"
import { mergeEventTexts } from "@codevisor/chat-core"
import {
  execTaskFinishedMessage,
  fromMachine,
  turnEndedMessage,
  waitingForUserMessage
} from "@codevisor/chat-core/src/session-event-messages.js"
import { run } from "@codevisor/server/src/test-support.js"
import { Effect } from "effect"
import { expect, it, vi } from "vitest"

import { override } from "./reading.js"
import { PATIENCE, startMachine } from "./tool-machine.js"

const EVENTS = 90
const AGENTS = 40
const LONGEST_REPLY = 900
const WORDS = ["Fertig ✅", "naïve", "ran\nthe tests", '"quoted" >', "👩‍💻 paired", "- a list item"]

const dice = (seed: number) => {
  let state = seed
  return (sides: number): number => {
    state = (state * 48_271) % 2_147_483_647
    return state % sides
  }
}

const backlogOf = (seed: number): ReadonlyArray<string> => {
  const roll = dice(seed)
  const reply = () =>
    Array.from({ length: 1 + roll(LONGEST_REPLY / 9) }, () => WORDS[roll(WORDS.length)]).join(" ")
  const kinds = [
    (id: string) =>
      turnEndedMessage(
        { id, title: reply().split(" ", 6).join(" ") },
        { stopReason: undefined, finalText: reply() },
        `sub-${id}`
      ),
    (id: string) =>
      turnEndedMessage({ id, title: "Fix it" }, { stopReason: "end_turn", finalText: reply() }),
    (id: string) => waitingForUserMessage({ id, title: "Ask" }, "question", undefined),
    (id: string) =>
      fromMachine(taskFinished(id, reply()), { id: `machine-${roll(3)}`, name: "Studio" }),
    (id: string) => ({
      text: `<codevisor-event type="feed.post" postId="${id}">\n${reply()}\n</codevisor-event>`
    })
  ]
  return Array.from({ length: EVENTS }, () => kinds[roll(kinds.length)]!(`a-${roll(AGENTS)}`).text)
}

const taskFinished = (sessionId: string, outputTail: string) =>
  execTaskFinishedMessage({
    sessionId,
    outputTail,
    task: {
      taskId: `task-of-${sessionId}`,
      command: "make",
      description: "Build",
      cwd: "/tmp",
      state: "exited",
      startedAt: "2026-12-30T00:00:00.000Z",
      outputPath: "/tmp/build log.txt"
    }
  })

const busyChat = async () => {
  const machine = await startMachine()
  const chat = await machine.newChat("Lead")
  const steered: Array<string> = []
  const texts = () =>
    machine.agents.prompts.map(([, input]) => (typeof input === "string" ? input : input.text))
  await machine.ask(chat.id, "prompt until cancelled")
  await vi.waitFor(() => expect(texts()).toHaveLength(1), PATIENCE)
  await vi.waitFor(async () => {
    const page = await run(machine.services.db.getTranscriptPage(chat.id, undefined, 1))
    expect(page.items.at(-1)).toHaveProperty("turnId")
  }, PATIENCE)
  const pile = async (events: ReadonlyArray<string>) => {
    for (const text of events) await run(queued(text))
  }
  const queued = (text: string, attachments?: ReadonlyArray<AttachmentRef>) =>
    machine.services.db.createPromptQueueItem(
      chat.id,
      text,
      attachments,
      undefined,
      undefined,
      "system"
    )
  const takeSteers = () =>
    override(machine.agents, {
      steer: (_agent, input) =>
        Effect.sync(() => {
          steered.push(typeof input === "string" ? input : input.text)
          return true
        })
    })
  const waiting = async () =>
    (await run(machine.services.db.listPromptQueue(chat.id))).map(({ text }) => text)
  return { ...machine, chat: chat.id, texts, queued, pile, takeSteers, steered, waiting }
}

it.each([11, 2_026, 77_003, 910_237])(
  "gives a busy chat everything that piled up as one message, shortened like Node does (%i)",
  async (seed) => {
    const { chat, post, texts, pile } = await busyChat()
    const events = backlogOf(seed)
    await pile(events)

    await post(`/v1/sessions/${chat}/cancel`, {})

    await vi.waitFor(() => expect(texts()).toHaveLength(2), PATIENCE)
    const merged = mergeEventTexts(events)
    expect(merged).toContain('type="session.digest"')
    expect(texts()[1]).toBe(merged)
  }
)

const uploaded = async (url: string, name: string): Promise<AttachmentRef> => {
  const answer = await fetch(`${url}/v1/files?name=${name}`, {
    method: "POST",
    body: name,
    headers: { "content-type": "image/png" }
  })
  const { id, mimeType, sizeBytes } = decode(FileMetadata)(await answer.json())
  return { fileId: id, name, mimeType, sizeBytes, kind: "image" }
}

it("keeps the pictures that came with each of them", async () => {
  const { server, agents, chat, post, texts, queued } = await busyChat()
  await run(queued("First", [await uploaded(server.url, "one.png")]))
  await run(queued("Second"))
  await run(queued("Third", [await uploaded(server.url, "two.png")]))

  await post(`/v1/sessions/${chat}/cancel`, {})

  await vi.waitFor(() => expect(texts()).toHaveLength(2), PATIENCE)
  expect(agents.prompts[1]?.[1]).toMatchObject({
    text: "First\n\nSecond\n\nThird",
    attachments: [{ name: "one.png" }, { name: "two.png" }]
  })
})

it("steers them into the running turn as one message, ahead of the user's next one", async () => {
  const { chat, post, pile, takeSteers, steered, waiting } = await busyChat()
  const events = backlogOf(5)
  takeSteers()
  await pile(events)

  await post(`/v1/sessions/${chat}/prompt`, { text: "Next task", delivery: "queue" })

  await vi.waitFor(() => expect(steered).toHaveLength(1), PATIENCE)
  expect(steered).toEqual([mergeEventTexts(events)])
  expect(await waiting()).toEqual(["Next task"])
})

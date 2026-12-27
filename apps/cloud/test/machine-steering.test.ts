import { TranscriptPage } from "@codevisor/api"
import { Schema } from "effect"
import { it, expect } from "vitest"

import { nextCommand, sessionClient, uploadEvents } from "./chat-command-test-support.js"
import { devLogin, connectMachine } from "./cloud-test-support.js"

const setup = async () => {
  const machine = await connectMachine(await devLogin(), "runner")
  const client = sessionClient(machine)
  const { call, session, project, id } = client
  expect(await call("open?supportsSteering=1", { session, project })).toMatchObject({
    runtime: { supportsSteering: true }
  })
  await call("prompt", { messageId: "first", text: "build" })
  await nextCommand(machine)
  const post = async (...events: Array<{ seq: number; kind: string; payload: unknown }>) => {
    expect((await uploadEvents(machine, id, "journal", events)).status).toBe(200)
  }
  await post(
    { seq: 1, kind: "session.updated", payload: { turnState: "started", turnId: "turn" } },
    {
      seq: 2,
      kind: "session.output",
      payload: {
        sessionUpdate: "agent_message_chunk",
        messageId: "answer",
        content: { type: "text", text: "working" }
      }
    }
  )
  return { ...client, post, next: async () => (await nextCommand(machine)).command }
}
const end = {
  seq: 5,
  kind: "session.updated",
  payload: { turnState: "ended", turnId: "turn", stopReason: "end_turn" }
}
const settlement = (steerId: string, outcome: string, seq = 3) => ({
  seq,
  kind: "session.updated",
  payload: { sessionUpdate: "steer_settled", steerId, outcome, startsTurn: false }
})
const claim = Schema.decodeUnknownSync(
  Schema.Struct({ steer: Schema.Struct({ steerId: Schema.String }) })
)
it("commits a live steer exactly once without consuming the next queued prompt", async () => {
  const { call, post, next } = await setup()
  const prompt = { text: "use blue", delivery: "steer", messageId: "blue" }
  const { steer } = claim(await call("prompt?steerTurn=first", prompt))
  expect(await call("prompt?steerTurn=first", prompt)).not.toHaveProperty("steer")
  await call("prompt", { delivery: "queue", messageId: "later", text: "next" })
  const event = settlement(steer.steerId, "absorbed")
  await post(event)
  await post(event)
  expect(await call("queue")).toMatchObject([{ id: "later" }])
  const page = Schema.decodeUnknownSync(TranscriptPage)(await call("transcript"))
  expect(page.items.filter((i) => i.role === "user").map((i) => i.text)).toEqual([
    "build",
    "use blue"
  ])
  expect(await call("prompt?steerTurn=first", prompt)).toMatchObject({ delivered: "sent" })
  await post(end)
  expect(await next()).toMatchObject({ promptId: "later" })
})
it("keeps rejected steering, protects Send Now from stale receipts and recovers an interrupted claim", async () => {
  const { call, request, post, next } = await setup()
  const input = { text: "original", messageId: "try", delivery: "steer" }
  const first = claim(await call("prompt?steerTurn=first", input))
  const change = { action: "edit", id: "try", text: "edited" }
  expect((await request("queue", change)).status).toBe(409)
  await post(settlement(first.steer.steerId, "dropped"))
  await call("queue", change)
  const offered = await call("queue?steerTurn=first", { action: "send-now", id: "try" })
  expect(offered).toMatchObject({ steer: { item: { text: "edited" } } })
  expect(claim(offered).steer.steerId).not.toBe(first.steer.steerId)
  await post(settlement(first.steer.steerId, "absorbed", 4), end)
  expect(await next()).toMatchObject({ text: "edited", promptId: "try" })
  expect(await call("queue")).toEqual([])
})
it("steers the selected queued item and leaves an older queue entry alone", async () => {
  const { call, post, next } = await setup()
  await call("prompt?steerTurn=wrong", { text: "wait", messageId: "later", delivery: "steer" })
  await call("prompt", { text: "now", messageId: "now" })
  const { steer } = claim(await call("queue?steerTurn=first", { action: "send-now", id: "now" }))
  await post(settlement(steer.steerId, "absorbed"), end)
  expect(await next()).toMatchObject({ promptId: "later" })
})

it("persists a split Markdown link as a file reference through finalization and event replay", async () => {
  const { post, call } = await setup()
  const file = {
    fileId: crypto.randomUUID(),
    name: "Six Ready.png",
    mimeType: "image/png",
    sizeBytes: 2345,
    kind: "image"
  }
  const chunk = { sessionUpdate: "agent_message_chunk", messageId: "answer" }
  const target = "sandbox:/mnt/data/Six%20Ready.png"
  const events = [
    {
      seq: 3,
      kind: "session.output",
      payload: { ...chunk, content: { type: "text", text: " ![Lobby](sandbox:/mnt/da" } }
    },
    {
      seq: 4,
      kind: "session.output",
      payload: {
        ...chunk,
        content: { type: "text", text: "ta/Six%20Ready.png)" },
        runnerFiles: [{ target, attachment: file }]
      }
    },
    end
  ]
  await post(...events)
  await post(...events)
  const page = Schema.decodeUnknownSync(TranscriptPage)(await call("transcript"))
  expect(page.items.at(-1)).toMatchObject({
    role: "assistant",
    text: "working ![Lobby](https://attachments.codevisor.invalid/" + file.fileId + ")",
    attachments: [file]
  })
})

it("keeps the full answer when a linked file arrives after the transcript preview", async () => {
  const { post, call } = await setup()
  const target = "screenshots.zip"
  const file = {
    fileId: crypto.randomUUID(),
    name: target,
    mimeType: "application/zip",
    sizeBytes: 125,
    kind: "file"
  }
  const text = "a".repeat(25000) + " [Screenshots](" + target + ")"
  await post(
    {
      seq: 3,
      kind: "session.output",
      payload: {
        sessionUpdate: "agent_message_chunk",
        messageId: "answer",
        content: { type: "text", text },
        runnerFiles: [{ target, attachment: file }]
      }
    },
    end
  )
  const page = Schema.decodeUnknownSync(TranscriptPage)(await call("transcript"))
  const answer = page.items.at(-1)!
  expect(answer.attachments).toEqual([file])
  expect(answer.textResource?.fields[0]?.sizeBytes).toBeGreaterThan(text.length)
})

it("attaches the file to its original message when steering splits a streamed reply", async () => {
  const { post, call } = await setup()
  const { steer } = claim(await call("prompt?steerTurn=first", { delivery: "steer", text: "now" }))
  const file = {
    fileId: crypto.randomUUID(),
    name: "screen.png",
    mimeType: "image/png",
    sizeBytes: 12,
    kind: "image"
  }
  await post(
    settlement(steer.steerId, "absorbed"),
    {
      seq: 4,
      kind: "session.output",
      payload: {
        sessionUpdate: "agent_message_chunk",
        messageId: "answer",
        content: { type: "text", text: " ![S](screen.png)" },
        runnerFiles: [{ target: "screen.png", attachment: file }]
      }
    },
    end
  )
  const page = Schema.decodeUnknownSync(TranscriptPage)(await call("transcript"))
  expect(page.items.find((i) => i.text.startsWith("working"))).toMatchObject({
    text: "working ![S](https://attachments.codevisor.invalid/" + file.fileId + ")",
    attachments: [file]
  })
})

it("exposes the current state and retains the sender across a queue edit and live delivery", async () => {
  const { post, call, id } = await setup()
  expect(await call("agent")).toMatchObject({ agentId: id, state: "working", lastReply: "working" })
  const sender = { sentByAgentId: crypto.randomUUID(), sentByAgentMachineId: crypto.randomUUID() }
  await call("prompt", { messageId: "msg", text: "one", ...sender })
  await call("queue", { action: "edit", id: "msg", text: "two" })
  expect(await call("detail")).toMatchObject({
    session: { id },
    promptQueue: [{ text: "two", ...sender }]
  })
  const { steer } = claim(await call("queue?steerTurn=first", { action: "send-now", id: "msg" }))
  await post(settlement(steer.steerId, "absorbed"), end)
  const page = Schema.decodeUnknownSync(TranscriptPage)(await call("transcript"))
  expect(page.items.find((item) => item.text === "two")).toMatchObject(sender)
})

it("deletes a steer awaiting a step only after the matching attempt was withdrawn", async () => {
  const { call, request, post } = await setup()
  const { steer } = claim(
    await call("prompt?steerTurn=first", { text: "held", messageId: "step", delivery: "steer" })
  )
  const route = "queue?steerTurn=first"
  const cancel = { action: "delete", id: "step" }
  expect(await call(route, cancel)).toMatchObject({
    step: { action: "delete", steerId: steer.steerId }
  })
  expect(await call(route, { ...cancel, action: "send-now" })).toMatchObject({
    step: { action: "send-now", steerId: steer.steerId }
  })
  expect((await request(route, { ...cancel, withdrawn: crypto.randomUUID() })).status).toBe(409)
  expect(await call("queue")).toMatchObject([{ id: "step", steered: true }])
  await call(route, { ...cancel, withdrawn: steer.steerId })
  await post(settlement(steer.steerId, "absorbed"), end)
  expect(await call("queue")).toEqual([])
  const page = Schema.decodeUnknownSync(TranscriptPage)(await call("transcript"))
  expect(page.items.some((i) => i.text === "held")).toBe(false)
})

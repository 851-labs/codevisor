import {
  TranscriptBodyResource,
  TranscriptBodyPage,
  TranscriptItemDetails,
  TranscriptPage
} from "@codevisor/api"
import { transcriptReadScenario } from "@codevisor/chat-store"
import { toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { Schema } from "effect"
import { expect, it } from "vitest"

import { sessionClient, uploadEvents } from "./chat-command-test-support.js"
import { connectMachine, devLogin } from "./cloud-test-support.js"

const activeTranscript = async (outputs: ReadonlyArray<unknown>) => {
  const token = await devLogin()
  const machine = await connectMachine(token, "runner")
  const client = sessionClient(machine)
  const { id, session, project, call } = client
  await call("open", { session, project })
  const events = [
    { seq: 1, kind: "session.updated", payload: { turnState: "started", turnId: "one" } },
    ...outputs.map((payload, index) => ({ seq: index + 2, kind: "session.output", payload }))
  ]
  expect((await uploadEvents(machine, id, "live", events)).status).toBe(200)
  const page = Schema.decodeUnknownSync(TranscriptPage)(await call("transcript"))
  const item = page.items.at(-1)!
  expect(item).toMatchObject({ isGenerating: true, hasDetails: true })
  const path = "transcript/" + item.id
  const details = async (after?: string) => {
    const query = after ? "?after=" + after : ""
    return Schema.decodeUnknownSync(TranscriptItemDetails)(await call(path + "/details" + query))
  }
  return { ...client, token, machine, page, item, path, details }
}

const parent = { sessionUpdate: "tool_call", toolCallId: "parent", title: "Inspect" }

it("restores live tool snapshots, paged output and text from the machine transcript", async () => {
  const rawOutput = { text: "x".repeat(18_000) }
  const text = "a".repeat(25_000)
  const { item, page, path, details, call } = await activeTranscript([
    parent,
    { sessionUpdate: "tool_call_update", toolCallId: "parent", status: "completed", rawOutput },
    { sessionUpdate: "agent_message_chunk", messageId: "reply", content: { type: "text", text } }
  ])
  const result = await details()
  expect(result).toMatchObject({
    itemId: item.id,
    revision: item.revision,
    eventCursor: page.eventCursor,
    entries: [
      {
        key: "tool:parent",
        payload: {
          ...parent,
          status: "completed",
          isSnapshot: true,
          stateRevision: 3,
          statePosition: 2,
          detailResource: {
            itemId: item.id,
            entryKey: "tool:parent",
            fields: [{ name: "rawOutput", revision: 3, encoding: "json", pageCount: 3 }]
          }
        }
      },
      {
        key: "message::reply",
        payload: {
          sessionUpdate: "agent_message_patch",
          text: text.slice(0, 24_000),
          totalLength: text.length,
          detailResource: { fields: [{ name: "text", generation: 0, pageCount: 4 }] }
        }
      }
    ]
  })
  expect(result.entries[0]?.payload).not.toHaveProperty("rawOutput")
  const read = async (key: string, field: string, revision: number) => {
    const query = new URLSearchParams({ key, field })
    let position: number | undefined = 0
    let output = ""
    while (position !== undefined) {
      const route = path + "/body?" + query + "&position=" + position
      const part: TranscriptBodyPage = Schema.decodeUnknownSync(TranscriptBodyPage)(
        await call(route)
      )
      expect(part).toMatchObject({ revision, position })
      if (part.nextPosition !== undefined) expect(part.nextPosition).toBeGreaterThan(position)
      output += part.text
      position = part.nextPosition
    }
    return output
  }
  expect(JSON.parse(await read("tool:parent", "rawOutput", 3))).toEqual(rawOutput)
  expect(await read("message::reply", "text", 0)).toBe(text)
})

it("keeps parent context outside page boundaries and supports reverse paging", async () => {
  const children = Array.from({ length: 32 }, (_, index) => ({
    sessionUpdate: "tool_call",
    toolCallId: "child" + index,
    parentToolCallId: "parent"
  }))
  const { details } = await activeTranscript([parent, ...children])
  const first = await details()
  expect(first.entries).toHaveLength(32)
  const last = await details(first.nextAfter)
  expect(last.entries.map((entry) => entry.key)).toEqual(["tool:parent", "tool:child31"])
  expect(last.nextAfter).toBeUndefined()
  expect(await details(last.previousBefore)).toEqual(first)
  const latest = await details("latest")
  expect(latest.entries).toHaveLength(33)
  expect(latest.entries[0]?.payload).toMatchObject({ ...parent, isSnapshot: true })
  expect((await details(latest.previousBefore)).entries.map((entry) => entry.key)).toEqual([
    "tool:parent"
  ])
})

it("checks machine, chat, key and cursor before serving item data", async () => {
  const { token, machine, id, path, request } = await activeTranscript([
    { ...parent, rawOutput: "x".repeat(18_000) }
  ])
  const other = sessionClient(await connectMachine(token, "other"), id)
  const sibling = sessionClient(machine)
  await sibling.call("open", { session: sibling.session, project: sibling.project })
  const body = path + "/body?key=tool%3Aparent&field=rawOutput"
  for (const route of [path + "/details", body]) {
    expect((await other.request(route)).status).toBe(404)
    expect((await sibling.request(route)).status).toBe(404)
    expect((await request(route, undefined, toBase64Url(new Uint8Array(32)))).status).toBe(403)
  }
  expect((await request(path + "/details?after=invalid")).status).toBe(400)
  expect((await request(path + "/body")).status).toBe(400)
  expect((await request(body + "&position=-1")).status).toBe(400)
  expect((await request(body + "&position=99")).status).toBe(404)
})

it("serves the advertised bodies and paged tool details of a streaming sandbox turn", async () => {
  const token = await devLogin()
  const machine = await connectMachine(token, "transcript")
  const { id, call, session, project } = sessionClient(machine)
  await call("open", { session, project })
  const { prompt, answer, plan, rawOutput, events } = transcriptReadScenario()
  await call("prompt", { text: prompt, messageId: "prompt" })
  const journal = events.map((event, i) => ({ ...event, seq: i + 1 }))
  const uploaded = await uploadEvents(machine, id, "t", journal)
  expect(uploaded.status).toBe(200)
  const page = Schema.decodeUnknownSync(TranscriptPage)(await call("transcript"))
  const [user, assistant] = page.items
  expect(user!.textResource?.fields[0]?.pageCount).toBe(9)
  expect(assistant!.isGenerating).toBe(true)
  const read = async (resource: TranscriptBodyResource) => {
    const field = resource.fields[0]!
    const path =
      "transcript/" +
      resource.itemId +
      "/body?key=" +
      encodeURIComponent(resource.entryKey) +
      "&field=" +
      field.name
    const blocks: string[] = []
    for (let position = 0; position < field.pageCount!; position++) {
      const block = Schema.decodeUnknownSync(TranscriptBodyPage)(
        await call(path + "&position=" + position)
      )
      expect(block).toMatchObject({
        position,
        encoding: field.encoding,
        revision: field.generation ?? field.revision
      })
      expect(block.nextPosition).toBe(position + 1 < field.pageCount! ? position + 1 : undefined)
      blocks.push(block.text)
    }
    return blocks.join("")
  }
  expect(await read(user!.textResource!)).toBe(prompt)
  expect(await read(assistant!.textResource!)).toBe(answer)
  expect(await read(assistant!.planResource!)).toBe(plan)
  const base = "transcript/" + assistant!.id
  const details = Schema.decodeUnknownSync(TranscriptItemDetails)(
    await call(base + "/details?after=latest")
  )
  expect(details.eventCursor).toBe(page.eventCursor)
  expect(details.previousBefore).toBeDefined()
  const earlier = Schema.decodeUnknownSync(TranscriptItemDetails)(
    await call(base + "/details?after=" + details.previousBefore)
  )
  expect(earlier.entries.map((entry) => entry.key)).toEqual([
    "tool:step-0",
    "tool:step-1",
    "tool:step-2",
    "tool:step-3"
  ])
  expect(earlier.previousBefore).toBeUndefined()
  const later = Schema.decodeUnknownSync(TranscriptItemDetails)(
    await call(base + "/details?after=" + earlier.nextAfter)
  )
  expect(later).toEqual(details)
  const tool = details.entries.find((entry) => entry.key === "tool:read")!
  expect(tool.payload).toMatchObject({ isSnapshot: true, title: "Read" })
  const { detailResource } = Schema.decodeUnknownSync(
    Schema.Struct({ detailResource: TranscriptBodyResource })
  )(tool.payload)
  expect(JSON.parse(await read(detailResource))).toEqual(rawOutput)
})

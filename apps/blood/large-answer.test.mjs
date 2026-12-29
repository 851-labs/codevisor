import assert from "node:assert/strict"
import { test } from "node:test"

import { createdAt, later, messageId, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const itemId = "9256419c-6e50-417c-acf4-051d85738b6a"
const entryKey = "message::" + messageId
const textRevision = 7
const textGeneration = 1
const canary = "The copper lantern is still lit."
const ending = "\n\n" + canary
const fullText = "Field notes\n\n".padEnd(25_000 - ending.length, "The tide is turning.\n") + ending
const blockSize = 8192
const pageCount = Math.ceil(fullText.length / blockSize)
const bodyGet = `GET /v1/sessions/${sessionId}/transcript/${itemId}/body?`

test("opening a chat reads the complete public final answer across four body pages", async (t) => {
  const { reply, positions } = await openAnswer(t)
  assert.deepEqual(
    positions.toSorted((a, b) => a - b),
    [0, 1, 2, 3]
  )
  assert.equal(reply.lines.length, 1)
  const [answer] = reply.lines
  assert.equal(answer.user, false)
  assert.equal(answer.message, itemId)
  assert.ok(!answer.streaming)
  assert.ok(!reply.truncated)
  assert.equal(answer.text.length, 25_000)
  assert.ok(answer.text.endsWith(ending))
  assert.equal(answer.text, fullText)
})

for (const [reason, change] of Object.entries({
  "a key using the item ID instead of the message ID": { key: "message::" + itemId },
  "a stale field revision": { revision: textRevision - 1 }
})) {
  test("the reader skips the body GET for " + reason, async (t) => {
    const { reply, positions } = await openAnswer(t, change)
    assert.deepEqual(positions, [])
    assertWithheld(reply)
  })
}

for (const [reason, lastPage] of Object.entries({
  "a stale generation": { revision: textGeneration - 1 },
  "the wrong position": { position: 2 }
})) {
  test("the reader withholds the entire answer when the last page has " + reason, async (t) => {
    const { reply, positions } = await openAnswer(t, { lastPage })
    assert.ok(positions.includes(3))
    assertWithheld(reply)
  })
}

function assertWithheld(reply) {
  assert.deepEqual(reply.lines, [])
  assert.ok(!JSON.stringify(reply).includes(canary))
}

async function openAnswer(
  t,
  { key = entryKey, revision = textRevision, lastPage, project, replyToLast } = {}
) {
  const positions = []
  const routes = bodyResponses(positions, lastPage, replyToLast)
  const { root, detail, requests } = await localServer(t, { routes })
  previewAnswer(detail, key, revision)
  project?.(detail)

  const reader = await worktree(root)
  t.after(() => reader.close())

  const reply = await reader.open(sessionId)
  assert.equal(reply.ok, true)
  assert.ok(requests.every((request) => request.startsWith("GET ")))
  return { reply, positions }
}

function previewAnswer(detail, key, revision) {
  const field = {
    name: "text",
    encoding: "text",
    sizeBytes: fullText.length * 2,
    pageCount,
    revision,
    generation: textGeneration
  }
  const item = detail.items.at(-1)
  Object.assign(item, {
    id: itemId,
    messageId,
    role: "assistant",
    phase: "final",
    isGenerating: false,
    startedAt: createdAt,
    endedAt: later,
    stopReason: "end_turn",
    revision: 4,
    text: fullText.slice(0, 24_000),
    textRevision,
    textGeneration,
    textPosition: 6,
    textResource: { itemId, entryKey: key, fields: [field] }
  })
  detail.items = [item]
  detail.hasMore = true
  detail.nextBefore = String(item.sequence)
  detail.nextAfter = "after:" + item.sequence
  mirrorTranscript(detail)
}

function bodyResponses(positions, lastPage, replyToLast) {
  const blocks = Array.from({ length: pageCount }, (_, position) => bodyPage(position))
  Object.assign(blocks.at(-1), lastPage)

  function respond(request, context) {
    const query = new URLSearchParams(request.slice(bodyGet.length))
    assert.equal(query.get("key"), entryKey)
    assert.equal(query.get("field"), "text")
    const position = Number(query.get("position") ?? 0)
    assert.ok(blocks[position])
    positions.push(position)
    if (position === pageCount - 1 && replyToLast) return replyToLast(blocks[position], context)
    return { status: 200, body: blocks[position] }
  }

  return new Proxy(
    {},
    {
      get(_, request) {
        if (typeof request !== "string" || !request.startsWith(bodyGet)) return undefined
        return (_req, context) => respond(request, context)
      }
    }
  )
}

function bodyPage(position) {
  const start = position * blockSize
  const page = {
    revision: textGeneration,
    encoding: "text",
    text: fullText.slice(start, start + blockSize),
    position
  }
  if (position + 1 < pageCount) page.nextPosition = position + 1
  return page
}

for (const [name, project] of [
  [
    "a changed audience",
    (page) => {
      page.conversation[0].audience = ["assistant"]
    }
  ],
  [
    "a subagent's answer",
    (page) => {
      page.items[0].sentByAgentId = "helper"
    }
  ],
  [
    "a different mirror",
    (page) => {
      page.conversation[0].text = "ok"
    }
  ],
  [
    "unfinished generation",
    (page) => {
      page.items[0].isGenerating = true
      mirrorTranscript(page)
    }
  ],
  [
    "analysis",
    (page) => {
      page.items[0].phase = "analysis"
      mirrorTranscript(page)
    }
  ],
  [
    "non-text fields",
    (page) => {
      page.items[0].textResource.fields[0].name = "result"
    }
  ],
  [
    "unbounded field sizes",
    (page) => {
      page.items[0].textResource.fields[0].sizeBytes = Number.MAX_SAFE_INTEGER - 1
    }
  ]
]) {
  test("does not request a long body for " + name, async (t) => {
    const { reply, positions } = await openAnswer(t, { project })
    assertWithheld(reply)
    assert.deepEqual(positions, [])
  })
}

for (const [name, change] of [
  [
    "a new item revision",
    (page) => {
      page.items[0].revision++
    }
  ],
  [
    "a reclassified answer",
    (page) => {
      page.items[0].phase = "commentary"
    }
  ],
  [
    "a mirror marked private",
    (page) => {
      page.conversation[0].private = true
    }
  ]
]) {
  test("rechecks the session after downloading an answer when it gains " + name, async (t) => {
    const { reply, positions } = await openAnswer(t, {
      replyToLast(body, { detail }) {
        change(detail)
        return { status: 200, body }
      }
    })
    assert.deepEqual(positions, [0, 1, 2, 3])
    assertWithheld(reply)
  })
}

for (const [reason, replyToLast] of [
  ["partial response", (body) => ({ status: 206, body })],
  ["missing body", () => ({ status: 404, body: {} })],
  [
    "oversized response",
    (body) => ({ status: 200, bytes: Buffer.from(" ".repeat(65536) + JSON.stringify(body)) })
  ],
  [
    "malformed UTF-8",
    (body) => {
      const bytes = Buffer.from(JSON.stringify(body))
      bytes[bytes.indexOf("lantern")] = 0xff
      return { status: 200, bytes }
    }
  ]
]) {
  test("the reader still shows the other turns after receiving " + reason, async (t) => {
    const { reply, positions } = await openAnswer(t, {
      replyToLast,
      project(page) {
        page.items.unshift({
          id: messageId,
          role: "user",
          isGenerating: false,
          sessionId,
          sequence: 1,
          text: "Show the report."
        })
        page.nextBefore = "1"
        mirrorTranscript(page)
      }
    })
    assert.deepEqual(positions, [0, 1, 2, 3])
    assert.deepEqual(
      reply.lines.map((row) => row.text),
      ["Show the report."]
    )
  })
}

for (const phase of [undefined, "commentary"]) {
  test(
    "loads a completed public answer without a stop reason, phase " + String(phase),
    async (t) => {
      const { reply, positions } = await openAnswer(t, {
        project(page) {
          page.items[0].phase = phase
          delete page.items[0].stopReason
          mirrorTranscript(page)
        }
      })
      assert.deepEqual(positions, [0, 1, 2, 3])
      assert.deepEqual(
        reply.lines.map((line) => line.text),
        [fullText]
      )
    }
  )
}

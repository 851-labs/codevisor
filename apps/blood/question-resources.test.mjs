import assert from "node:assert/strict"
import { test } from "node:test"

import { cancel, first, owner, detail, refuses } from "./question-fixture.mjs"
import { projectQuestion } from "./question.mjs"

function commentary(text = "Two choices first.", pageCount = 1) {
  const page = detail()
  const turn = owner(page)
  Object.assign(turn, {
    phase: "commentary",
    text,
    messageId: "answer-1",
    textPosition: 3,
    textRevision: 5,
    textGeneration: 0,
    textResource: {
      itemId: turn.id,
      entryKey: "message::answer-1",
      fields: [
        {
          name: "text",
          encoding: "text",
          sizeBytes: text.length * 2,
          pageCount,
          generation: 0,
          revision: 5
        }
      ]
    }
  })
  Object.assign(page.conversation.at(-1), { messageId: turn.messageId, text })
  return page
}

test("complete UTF-16 commentary is accepted across a surrogate pair at a page boundary", () => {
  const text = "a".repeat(8191) + "🍤" + "b".repeat(8191)
  const page = commentary(text, 3)
  const offer = projectQuestion(page)
  assert.deepEqual(offer.answer(page, cancel), {
    questionId: "call:layout/2?view=1",
    body: { outcome: "cancelled" }
  })
  assert.doesNotMatch(JSON.stringify(offer), /🍤|answer-1/)
  refuses(page, (next) => (owner(next).textResource.fields[0].pageCount = 2), "missing page")
  refuses(page, (next) => (owner(next).textResource.fields[0].sizeBytes += 2), "partial text")
})

test("nested private or truncated resources withdraw both choices and cancellation", () => {
  const page = commentary()
  for (const locate of [(turn) => turn.textResource, (turn) => turn.textResource.fields[0]]) {
    for (const flag of [
      { hidden: true },
      { truncated: true },
      { isSnapshot: false },
      { partial: true },
      { _meta: { private: true } },
      { annotations: { audience: ["assistant"] } },
      { parentToolCallId: "child" },
      { channel: "analysis" },
      { visibility: "private" }
    ]) {
      refuses(page, (next) => Object.assign(locate(owner(next)), flag), JSON.stringify(flag))
    }
  }
  refuses(
    page,
    (next) => {
      Object.defineProperty(owner(next).textResource.fields[0], "generation", {
        enumerable: true,
        get: () => assert.fail("resource getter")
      })
    },
    "getter"
  )
})

test("a preview at the production limit still needs to account for every byte and field", () => {
  const page = commentary("a".repeat(24_000), 3)
  refuses(
    page,
    (next) => {
      owner(next).textResource.fields[0].sizeBytes += 2
    },
    "one more character offscreen"
  )
  refuses(
    page,
    (next) => {
      const fields = owner(next).textResource.fields
      fields.push({ ...fields[0], name: "thinking", hidden: true })
    },
    "extra field"
  )
  assert.equal(projectQuestion(commentary("a".repeat(24_001), 3)), undefined)
})

test("anonymous top-level text uses its first event position as its fallback ID", () => {
  const page = commentary()
  const turn = owner(page)
  delete turn.phase
  turn.messageId = turn.textResource.entryKey = page.conversation.at(-1).messageId = "text:3"
  assert.ok(projectQuestion(page))
  refuses(page, (next) => (owner(next).textPosition = 4), "rebound text")
})

test("only the matching top-level text resource can establish complete public commentary", () => {
  const page = commentary()
  for (const change of [
    { itemId: "other" },
    { entryKey: "message::another" },
    { entryKey: "message:child:answer-1" },
    { entryKey: "imported-text" },
    { entryKey: "text:3" },
    { fields: [] }
  ]) {
    refuses(page, (next) => Object.assign(owner(next).textResource, change), JSON.stringify(change))
  }
  for (const change of [
    { name: "thinking" },
    { encoding: "json" },
    { generation: 1 },
    { revision: 4 },
    { pageCount: 0 },
    { sizeBytes: 0 },
    { sizeBytes: 240_000 }
  ]) {
    refuses(
      page,
      (next) => Object.assign(owner(next).textResource.fields[0], change),
      JSON.stringify(change)
    )
  }
  refuses(page, (next) => delete owner(next).textResource, "missing resource")
  refuses(page, (next) => (owner(next).textPosition = 6), "inconsistent position")
  refuses(page, (next) => (next.eventCursor = 4), "future text revision")
})

test("hidden context or sensitive requests in commentary disqualify a public-looking card", () => {
  for (const text of [
    "See ＜co**devisor-event＞",
    "See %253Ccodevisor-event",
    "See &#x3c;codevisor-quote",
    "See <codev",
    "Paste your API key.",
    "Please grant access.",
    "The MCP server needs a response."
  ]) {
    refuses(
      commentary(),
      (next) => {
        owner(next).text = next.conversation.at(-1).text = text
        owner(next).textResource.fields[0].sizeBytes = text.length * 2
      },
      text
    )
  }
})

test("a cursor rollback or replacement resource invalidates the existing offer", () => {
  const page = commentary()
  const offer = projectQuestion(page)
  const earlier = structuredClone(page)
  earlier.eventCursor--
  const replacement = structuredClone(page)
  replacement.eventCursor++
  const turn = owner(replacement)
  turn.textGeneration++
  turn.textResource.fields[0].generation++
  turn.textRevision++
  turn.textResource.fields[0].revision++
  const changed = commentary("Two choices later.")
  for (const next of [earlier, replacement, changed]) {
    assert.ok(projectQuestion(next))
    assert.equal(offer.matches(next), false)
    assert.equal(offer.answer(next, first), undefined)
    assert.equal(offer.answer(next, cancel), undefined)
  }
})

test("a private plan resource cannot accompany an otherwise public question", () => {
  const page = commentary()
  const turn = owner(page)
  turn.planDocument = "Compare both layouts."
  turn.planResource = {
    itemId: turn.id,
    entryKey: "plan",
    fields: [
      {
        name: "text",
        encoding: "text",
        sizeBytes: turn.planDocument.length * 2,
        revision: 6,
        generation: 6,
        pageCount: 1
      }
    ]
  }
  refuses(page, (next) => (owner(next).planResource.fields[0].hidden = true), "private plan field")
  refuses(page, (next) => (owner(next).planResource.fields[0].sizeBytes += 8), "truncated plan")
  refuses(page, (next) => (owner(next).planResource.entryKey = "thinking"), "wrong resource")
})

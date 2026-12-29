import assert from "node:assert/strict"
import { test } from "node:test"

import { messageId } from "./delivery-fixture.mjs"
import { claudeId, cancel, submit, pick, pending, claude, page } from "./question-fixture.mjs"
import { projectQuestion } from "./question.mjs"

test("only display fields cross the reader boundary, with no provider identifiers or context", () => {
  const wire = {
    message: "",
    questions: [
      {
        header: "",
        question: "Which view?\nPick one.",
        multi_select: false,
        allows_other: true,
        options: [
          { label: "List (recommended)", hint: "" },
          { label: "Grid", hint: "" }
        ]
      },
      {
        header: "Checks",
        question: "What should run?",
        multi_select: true,
        allows_other: true,
        options: [
          { label: "Lint", hint: "Check style" },
          { label: "Tests", hint: "" },
          { label: "Docs", hint: "" }
        ]
      },
      { header: "", question: "Which city?", multi_select: false, allows_other: true, options: [] }
    ]
  }
  for (const [source, multiple] of [
    [claude(), true],
    [page(), false]
  ]) {
    const detail = JSON.parse(JSON.stringify(source))
    const before = structuredClone(detail)
    const offer = projectQuestion(detail)
    wire.questions[1].multi_select = multiple
    assert.deepEqual(offer.wire, wire)
    assert.deepEqual(JSON.parse(JSON.stringify(offer)), { wire })
    assert.deepEqual(detail, before)
  }
})

test("Claude picks produce exact spec keys, original label order and trimmed Other answers", () => {
  const detail = claude()
  const original = structuredClone(detail.pendingQuestion.questions)
  const offer = projectQuestion(detail)
  const action = submit(
    { question: 1, options: [2, 0], other: "  Fast checks only \n" },
    { question: 2, options: [], other: "\t Montréal  " },
    pick(0, 0)
  )
  const before = structuredClone(action)
  assert.deepEqual(offer.answer(detail, action), {
    questionId: claudeId,
    body: {
      outcome: "answered",
      answers: {
        question_0: { answers: ["List (recommended)"] },
        question_1: { answers: ["Lint", "Docs", "Fast checks only"] },
        question_2: { answers: ["Montréal"] }
      }
    }
  })
  assert.deepEqual(action, before)
  assert.deepEqual(detail.pendingQuestion.questions, original)
  const fresh = claude()
  assert.deepEqual(offer.answer(fresh, cancel), { questionId: claudeId, body: cancel })
  delete fresh.pendingQuestion.questions[1].multiSelect
  assert.ok(projectQuestion(fresh))
  assert.equal(offer.answer(fresh, submit(pick(0, 0))), undefined)
  assert.equal(offer.answer(fresh, cancel), undefined)
})

test("Codex allows skipped pages, Other and cancellation until the turn is parked", () => {
  const request = pending()
  delete request.autoResolutionMs
  const detail = page(request)
  detail.items[0].interactions.unshift({
    id: "past",
    kind: "question",
    answer: { outcome: "replied" },
    payload: { questions: [] }
  })
  const offer = projectQuestion(detail)
  assert.equal(offer.wire.message, "")
  const action = submit({ ...pick(0), other: " Map " })
  assert.deepEqual(offer.answer(detail, action), {
    questionId: request.questionId,
    body: { outcome: "answered", answers: { view: { answers: ["Map"] } } }
  })
  assert.deepEqual(offer.answer(detail, cancel), { questionId: request.questionId, body: cancel })
  detail.items[0].stopKind = "pausedForUpdate"
  assert.equal(projectQuestion(detail), undefined)
  assert.equal(offer.answer(detail, action), undefined)
  assert.equal(offer.answer(detail, cancel), undefined)
})

test("an offer survives unrelated updates but a changed snapshot invalidates submit and cancel", () => {
  const detail = page()
  const offer = projectQuestion(detail)
  detail.eventCursor++
  detail.session.title = "New title"
  detail.items[0].revision++
  assert.equal(offer.matches(detail), true)

  const changes = [
    (d) => d.pendingQuestion.questions.push({ ...d.pendingQuestion.questions[2], id: "another" }),
    (d) => (d.pendingQuestion.questions[1].options[0].description = "New hint"),
    (d) => (d.pendingQuestion.questions[0].id = "replacement"),
    (d) => {
      const question = d.pendingQuestion.questions[0]
      question.options = question.options.toReversed()
    },
    (d) => (d.pendingQuestion.questions[1].allowsOther = false),
    (d) => (d.pendingQuestion.autoResolutionMs = 40000),
    (d) => (d.session.checkoutId = "other-checkout"),
    (d) => (d.session.workspaceId = "other-workspace"),
    (d) => (d.session.agentSessionId = "new-agent"),
    (d) => (d.session.id = d.items[0].sessionId = "other-chat"),
    (d) => (d.session.serverId = d.pendingQuestion.serverId = "other-server"),
    (d) => (d.items[0].id = d.conversation[0].id = "726b1741-c626-430b-ba25-d5ee422ddd21")
  ]
  for (const change of changes) {
    const fresh = page()
    change(fresh)
    assert.ok(projectQuestion(fresh))
    assert.equal(offer.matches(fresh), false)
    assert.equal(offer.answer(fresh, submit(pick(0, 1))), undefined)
    assert.equal(offer.answer(fresh, cancel), undefined)
  }

  detail.pendingQuestion.questions[0].options[1].label = "Masonry"
  assert.equal(offer.wire.questions[0].options[1].label, "Grid")
  assert.equal(offer.answer(detail, submit(pick(0, 1))), undefined)
  assert.equal(offer.matches(page()), true)
})

test("a closed or newly private question immediately invalidates both actions", () => {
  const offer = projectQuestion(page())
  for (const change of [
    (d) => delete d.pendingQuestion,
    (d) => delete d.pendingQuestion.serverId,
    (d) => (d.items[0].interactions[0].answer = { outcome: "autoResolved" }),
    (d) => (d.session.isArchived = true),
    (d) => (d.items[0].metadata = { private: true }),
    (d) => (d.pendingQuestion.questions[2].isSecret = true)
  ]) {
    const fresh = page()
    change(fresh)
    assert.equal(projectQuestion(fresh), undefined)
    assert.equal(offer.matches(fresh), false)
    assert.equal(offer.answer(fresh, submit(pick(0, 0))), undefined)
    assert.equal(offer.answer(fresh, cancel), undefined)
  }
})

test("unverified, unavailable, bot and non-question sessions cannot offer a card", () => {
  assert.ok(projectQuestion(page()))
  for (const change of [
    { origin: "imported" },
    { createdBy: "agent" },
    { createdByAgentId: "worker" },
    { isArchived: true },
    { archivedAt: "yesterday" },
    { isDetached: true },
    { isBot: true },
    { latestBotMessage: {} },
    { harnessId: "pi" },
    { labels: { "codevisor-bot": "bot" } },
    { labels: { "codevisor-sandbox-restore": "yes" } },
    { actionRequired: false },
    { actionRequiredKind: "approval" },
    { actionRequiredKind: "planApproval" },
    { pendingPlanApproval: true },
    { sidebarState: "idle" },
    { checkoutId: "" },
    { serverId: "different" }
  ]) {
    const detail = page()
    Object.assign(detail.session, change)
    assert.equal(projectQuestion(detail), undefined, JSON.stringify(change))
  }
  for (const change of [
    { pendingQuestion: null },
    { pendingPlanApproval: true },
    { hasNewer: true },
    { updateGate: {} },
    { autoResume: {} },
    { items: [] },
    { conversation: [] }
  ]) {
    assert.equal(projectQuestion({ ...page(), ...change }), undefined)
  }
})

function commentary(item, copy, text) {
  item.text = copy.text = text
  item.messageId = copy.messageId = "answer-1"
  Object.assign(item, { phase: "commentary", textPosition: 1, textRevision: 4, textGeneration: 0 })
  item.textResource = {
    itemId: item.id,
    entryKey: "message::answer-1",
    fields: [
      {
        name: "text",
        encoding: "text",
        sizeBytes: text.length * 2,
        pageCount: 1,
        generation: 0,
        revision: 4
      }
    ]
  }
}

test("the public assistant copy must contain one matching unanswered interaction", () => {
  const baseline = page()
  commentary(baseline.items[0], baseline.conversation[0], "Which view?")
  assert.ok(projectQuestion(baseline))
  const changes = [
    (item) => delete item.interactions,
    (item) => item.interactions.push(item.interactions[0]),
    (item) => (item.interactions[0].answer = { outcome: "answered" }),
    (item) => (item.interactions[0].kind = "approval"),
    (item) => (item.interactions[0].id = "old"),
    (item) => (item.interactions[0].payload.message = "Outdated"),
    (item) => (item.interactions[0].payload.questions = pending().questions.toReversed()),
    (item) => (item.sessionId = "other-chat"),
    (item) => (item.phase = "analysis"),
    (item) => delete item.textResource,
    (item, copy) => commentary(item, copy, "See <code**visor-event>"),
    (item) => (item.origin = "event"),
    (item) => (item.attribution = {}),
    (item) => (item.setupRequests = [{ questionId: "request:7/part" }]),
    (item, copy) => (item.role = copy.role = "user"),
    (_, copy) => (copy.id = "different"),
    (_, copy) => (copy.text = "Different")
  ]
  for (const change of changes) {
    const detail = structuredClone(baseline)
    change(detail.items[0], detail.conversation[0])
    assert.equal(projectQuestion(detail), undefined)
  }
})

test("an unrelated turn is harmless unless its copy, identity or setup conflicts", () => {
  const detail = page()
  const copy = { ...detail.conversation[0], id: "previous", text: "Earlier" }
  const item = { ...copy, sessionId: detail.session.id, sequence: 1 }
  detail.items.unshift(item)
  detail.conversation.unshift(copy)
  const offer = projectQuestion(detail)
  assert.equal(offer.answer(detail, cancel).body.outcome, "cancelled")

  copy.id = messageId
  assert.equal(projectQuestion(detail), undefined)
  item.id = messageId
  assert.equal(projectQuestion(detail), undefined)
  item.id = copy.id = "previous"
  item.setupRequests = [{ questionId: "past", presentation: "iosInstall", outcome: "answered" }]
  assert.ok(projectQuestion(detail))
  item.setupRequests[0].questionId = detail.pendingQuestion.questionId
  assert.equal(projectQuestion(detail), undefined)
  item.setupRequests = [{ questionId: "past", presentation: "iosInstall" }]
  assert.equal(projectQuestion(detail), undefined)
})

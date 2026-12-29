import assert from "node:assert/strict"

import { chat, createdAt, later, messageId, mirrorTranscript } from "./delivery-fixture.mjs"
import { projectQuestion } from "./question.mjs"

export const claudeId = "0d4032cb-2a62-4bf3-95a0-6001f78d83f1"
export const cancel = { outcome: "cancelled" }
export const submit = (...answers) => ({ outcome: "answered", answers })
export const pick = (question, ...options) => ({ question, options })

export function pending() {
  return {
    sessionUpdate: "question",
    questionId: "request:7/part",
    serverId: "local",
    autoResolutionMs: 30000,
    questions: [
      {
        id: "view",
        question: "Which view?\nPick one.",
        options: [{ label: "List (recommended)" }, { label: "Grid" }],
        allowsOther: true
      },
      {
        id: "checks",
        header: "Checks",
        question: "What should run?",
        allowsOther: true,
        options: [
          { label: "Lint", description: "Check style" },
          { label: "Tests" },
          { label: "Docs" }
        ]
      },
      { id: "city", question: "Which city?", options: [], allowsOther: true }
    ]
  }
}

export function claude() {
  const request = pending()
  request.questionId = claudeId
  delete request.autoResolutionMs
  for (const [index, spec] of request.questions.entries()) spec.id = "question_" + index
  request.questions[1].multiSelect = true
  return page(request, "claude-code")
}

export function page(request = pending(), harnessId = "codex") {
  const { session } = chat().detail
  Object.assign(session, {
    harnessId,
    sidebarState: "waitingForUser",
    actionRequired: true,
    actionRequiredKind: "question"
  })
  const copy = { id: messageId, role: "assistant", text: "", createdAt, isGenerating: false }
  const payload = { questions: request.questions }
  const item = {
    ...copy,
    sessionId: session.id,
    sequence: 2,
    hasDetails: true,
    revision: 4,
    turnId: "fe7068d4-cfaf-4ace-b29d-84a7275b2c08",
    startedAt: createdAt,
    endedAt: later,
    updatedAt: later,
    interactions: [{ id: request.questionId, kind: "question", payload }]
  }
  return {
    session,
    items: [item],
    conversation: [copy],
    pendingQuestion: request,
    hasNewer: false,
    hasMore: true,
    eventCursor: 6
  }
}

export const first = submit(pick(0, 0))
export const owner = (snapshot) => snapshot.items.at(-1)
export const interaction = (snapshot) => owner(snapshot).interactions[0]

export function choice(id = "layout") {
  return {
    id,
    question: "Which layout?",
    options: [{ label: "List" }, { label: "Grid" }],
    allowsOther: true
  }
}

export function detail(questions = [choice()], request = {}, harnessId = "codex") {
  const { detail: snapshot } = chat()
  Object.assign(snapshot.session, {
    harnessId,
    sidebarState: "waitingForUser",
    actionRequired: true,
    actionRequiredKind: "question"
  })
  snapshot.pendingQuestion = {
    serverId: snapshot.session.serverId,
    sessionUpdate: "question",
    questionId: "call:layout/2?view=1",
    questions,
    ...request
  }
  const turn = owner(snapshot)
  delete turn.phase
  Object.assign(turn, {
    id: "726b1741-c626-430b-ba25-d5ee422ddd21",
    turnId: "fe7068d4-cfaf-4ace-b29d-84a7275b2c08",
    text: "",
    startedAt: createdAt,
    endedAt: later,
    hasDetails: true,
    interactions: [
      { id: snapshot.pendingQuestion.questionId, kind: "question", payload: { questions } }
    ]
  })
  mirrorTranscript(snapshot)
  return JSON.parse(JSON.stringify(snapshot))
}

export function claudeForm(questions = [choice("question_0")]) {
  return detail(questions, { questionId: claudeId }, "claude-code")
}

export function changeSpec(snapshot, change, index = 0) {
  Object.assign(snapshot.pendingQuestion.questions[index], change)
  interaction(snapshot).payload.questions = structuredClone(snapshot.pendingQuestion.questions)
}

export function refuses(snapshot, change, reason) {
  const offer = projectQuestion(snapshot)
  assert.ok(offer, "valid before " + reason)
  const fresh = structuredClone(snapshot)
  change(fresh)
  assert.equal(projectQuestion(fresh), undefined, reason)
  assert.equal(offer.matches(fresh), false, reason)
  assert.equal(offer.answer(fresh, first), undefined, reason)
  assert.equal(offer.answer(fresh, cancel), undefined, reason)
}

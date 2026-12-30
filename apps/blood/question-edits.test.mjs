import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId, setSession } from "./delivery-fixture.mjs"
import { page } from "./question-fixture.mjs"
import { permissionId, questionServer, replaceQuestion } from "./question-server.mjs"
import { projectQuestion } from "./question.mjs"
import { managedClient } from "./worktree.mjs"

const local = { skip: process.platform === "win32" }
const choices = ["Allow", "Deny"]
function edits(detail, message = "Editing Sidebar.swift") {
  return {
    sessionUpdate: "question",
    serverId: detail.session.serverId,
    questionId: permissionId,
    message,
    questions: [
      {
        id: "approval",
        header: "Edits",
        question: "Allow these file edits?",
        isApproval: true,
        allowsOther: false,
        options: choices.map((label) => ({ label }))
      }
    ]
  }
}

function snapshot(message) {
  const detail = page()
  detail.session.actionRequiredKind = "approval"
  replaceQuestion(detail, edits(detail, message))
  return detail
}

async function setup(t, mode = "interactive") {
  const s = await questionServer(t, { managed: true })
  setSession(s, { actionRequiredKind: "approval" })
  replaceQuestion(s.detail, edits(s.detail))
  const client = await managedClient(s.home, mode)
  t.after(() => client.close())
  return { ...s, client, reply: await client.open(sessionId) }
}

for (const message of [
  "Editing Sidebar.swift",
  "Editing Tests.ts +2 more",
  "Editing My notes.md"
]) {
  test("Codex edit review exposes the exact provider summary " + message, () => {
    const detail = snapshot(message)
    const offer = projectQuestion(detail)
    assert.deepEqual(offer.wire, {
      edits: true,
      message,
      questions: [
        {
          header: "Edits",
          question: "Allow these file edits?",
          multi_select: false,
          allows_other: false,
          options: choices.map((label) => ({ label, hint: "" }))
        }
      ]
    })
    assert.equal(offer.extendsRequest(detail), false)
    for (const action of [
      { decision: "Allow for session" },
      { decision: "allow" },
      { outcome: "cancelled" },
      { decision: "Allow", other: true },
      { outcome: "answered", answers: [{ question: 0, options: [0] }] }
    ])
      assert.equal(offer.answer(detail, action), undefined)
  })
}

test("file edit review rejects ambiguous, private, and incomplete summaries", () => {
  for (const message of [
    "Editing files",
    "Editing ",
    "Editing ../file",
    "Editing test.swift...",
    "Editing README.md +0 more",
    "Editing a.md +3",
    "Editing .env",
    "Editing .env.local",
    "Editing id_rsa",
    "Editing my_token.txt",
    "Editing fo\no",
    "Editing f\u202eoo",
    "Edited a.md",
    "Editing \u0000x",
    "Editing " + "x".repeat(257)
  ]) {
    assert.equal(projectQuestion(snapshot(message)), undefined, message)
  }
})

test("file edits never accept a changed mirror or any extra provider choice", () => {
  for (const change of [
    (d) => {
      d.session.harnessId = "claude-code"
    },
    (d) => {
      d.session.actionRequiredKind = "question"
    },
    (d, p) => {
      p.questions[0].header = "Permissions"
    },
    (d, p) => {
      p.questions[0].options.reverse()
    },
    (d, p) => {
      p.questions[0].options.push({ label: "Allow for session" })
    },
    (d, p) => {
      p.questions[0].allowsOther = true
    },
    (d, p) => {
      p.questions[0].options[0].description = "Yes"
    },
    (d, p) => {
      p.autoResolutionMs = 100
    }
  ]) {
    const d = snapshot()
    const p = d.pendingQuestion
    change(d, p)
    replaceQuestion(d, p)
    assert.equal(projectQuestion(d), undefined, String(change))
  }
  const detail = snapshot()
  const payload = detail.items.at(-1).interactions[0].payload
  payload.questions[0] = {
    ...payload.questions[0],
    header: "Command",
    question: "Allow this command to run?",
    options: [{ label: "Allow" }, { label: "Allow for session" }, { label: "Deny" }]
  }
  assert.equal(projectQuestion(detail), undefined)
})

for (const decision of choices)
  test("an explicit file edit " + decision + " sends exactly one answer", local, async (t) => {
    const s = await setup(t)
    const { ticket } = s.reply.question
    assert.equal(s.reply.question.edits, true)
    assert.equal(s.reply.ticket, undefined)
    assert.deepEqual(s.writes(), [])
    s.respond(
      { status: 202, body: { questionId: permissionId, outcome: "answered" } },
      { request: permissionId }
    )
    const input = { ticket, decision }
    const results = await Promise.all([s.client.answer(input), s.client.answer(input)])
    assert.equal(results.filter((result) => result.ok).length, 1)
    assert.deepEqual(s.writes(), [
      "POST /v1/sessions/" + sessionId + "/questions/" + permissionId + "/answer"
    ])
    const { clientActionId, ...body } = s.bodies[0]
    assert.match(clientActionId, /^[0-9a-f-]{36}$/)
    assert.deepEqual(body, { outcome: "answered", answers: { approval: { answers: [decision] } } })
  })

test(
  "file approval never carries to another requested edit or grants session-wide access",
  local,
  async (t) => {
    const s = await setup(t)
    const { ticket } = s.reply.question
    assert.equal((await s.client.answer({ ticket, decision: "Allow for session" })).ok, false)
    const latest = await s.client.open(sessionId)
    replaceQuestion(s.detail, edits(s.detail, "Editing Header.swift"))
    assert.equal(
      (await s.client.answer({ ticket: latest.question.ticket, decision: "Allow" })).ok,
      false
    )
    assert.deepEqual(s.writes(), [])
    const next = await s.client.open(sessionId)
    assert.equal(next.question.continuation, undefined)
    assert.notEqual(next.question.ticket, ticket)
  }
)

test("read-only sessions never offer a file edit decision", local, async (t) => {
  const s = await setup(t, "read-only")
  assert.equal(s.reply.question, undefined)
  assert.deepEqual(s.writes(), [])
})

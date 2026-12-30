import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId, setSession } from "./delivery-fixture.mjs"
import { page } from "./question-fixture.mjs"
import { permissionId, questionServer, replaceQuestion } from "./question-server.mjs"
import { projectQuestion } from "./question.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const choices = ["Allow", "Allow for session", "Deny"]
const message = "/bin/zsh -lc 'bun test apps/blood/question-command.test.mjs'"
function command(serverId) {
  return {
    questionId: permissionId,
    sessionUpdate: "question",
    serverId,
    message,
    questions: [
      {
        id: "approval",
        header: "Command",
        question: "Allow this command to run?",
        allowsOther: false,
        isApproval: true,
        options: choices.map((label) => ({ label }))
      }
    ]
  }
}

function approval() {
  const detail = page()
  detail.session.actionRequiredKind = "approval"
  replaceQuestion(detail, command(detail.session.serverId))
  return detail
}

async function setup(t, mode) {
  const server = await questionServer(t, { managed: !!mode })
  setSession(server, { actionRequiredKind: "approval" })
  replaceQuestion(server.detail, command(server.detail.session.serverId))
  let client
  if (mode) client = await managedClient(server.home, mode)
  else client = await worktree(server.root, { live: true })
  t.after(() => client.close())
  const reply = await client.open(sessionId)
  return { ...server, client, reply }
}

test("command review exposes the complete inline command and exactly the Codex choices", () => {
  const detail = approval()
  const offer = projectQuestion(detail)
  assert.deepEqual(offer.wire, {
    command: true,
    message,
    questions: [
      {
        header: "Command",
        question: "Allow this command to run?",
        multi_select: false,
        allows_other: false,
        options: choices.map((label) => ({ label, hint: "" }))
      }
    ]
  })
  assert.equal(offer.extendsRequest(detail), false)
  const pending = detail.pendingQuestion
  pending.message = "bun test"
  assert.equal(projectQuestion(detail), undefined)
  replaceQuestion(detail, pending)
  assert.equal(offer.matches(detail), false)
  assert.equal(offer.answer(detail, { decision: "Allow" }), undefined)
})

test("missing, sensitive, obscured and truncated commands stay outside the reader", () => {
  const detail = approval()
  for (const value of [
    undefined,
    "",
    {},
    "  ",
    "bun test\nmore",
    "echo <codevisor-hidden>",
    "echo \u202etest",
    "echo \u200b",
    "echo api_key",
    "echo 'sec'\u0027ret'",
    "echo private",
    "echo ghp_123456789",
    "echo ...",
    "echo ".repeat(104) + "ok",
    "echo session_id",
    "echo https://example.test"
  ]) {
    replaceQuestion(detail, { ...command(detail.session.serverId), message: value })
    assert.equal(projectQuestion(detail), undefined)
  }
})

test("ordinary questions, mixed approval payloads and other harnesses cannot enter command review", () => {
  for (const patch of [
    (d) => {
      d.session.actionRequiredKind = "question"
    },
    (d) => {
      d.session.harnessId = "claude-code"
    },
    (d, p) => {
      p.serverId = "other"
    },
    (d, p) => {
      p.questionId = "other"
    },
    (d, p) => {
      p.autoResolutionMs = 1
    },
    (d, p) => {
      p.questions.push(p.questions[0])
    },
    (d, p, q) => {
      q.question = "Allow these file edits?"
    },
    (d, p, q) => {
      delete q.isApproval
    },
    (d, p, q) => {
      q.isSecret = false
    },
    (d, p, q) => {
      q.allowsOther = true
    },
    (d, p, q) => {
      q.options.reverse()
    },
    (d, p, q) => {
      q.options[0].description = "Other"
    },
    (d, p, q) => {
      q.options.pop()
    },
    (d, p, q) => {
      q.id = "other"
    }
  ]) {
    const detail = approval()
    const p = detail.pendingQuestion
    patch(detail, p, p.questions[0])
    replaceQuestion(detail, p)
    assert.equal(projectQuestion(detail), undefined, String(patch))
  }
})

for (const decision of choices) {
  test("command approval sends exactly one explicit " + decision + " decision", async (t) => {
    const { client, reply, respond, writes, bodies } = await setup(t)
    const { ticket } = reply.question
    assert.equal(reply.ticket, undefined)
    assert.equal(reply.question.message, message)
    assert.deepEqual(writes(), [])
    respond(
      { status: 202, body: { questionId: permissionId, outcome: "answered" } },
      { request: permissionId }
    )
    const input = { ticket, decision }
    const results = await Promise.all([client.answer(input), client.answer(input)])
    assert.equal(results.filter((row) => row.ok).length, 1)
    assert.deepEqual(writes(), [
      "POST /v1/sessions/" + sessionId + "/questions/" + permissionId + "/answer"
    ])
    const { clientActionId, ...body } = bodies[0]
    assert.match(clientActionId, /^[0-9a-f-]{36}$/)
    assert.deepEqual(body, { outcome: "answered", answers: { approval: { answers: [decision] } } })
    assert.equal((await client.open(sessionId)).question_status, "accepted")
  })
}

test("approval refuses ordinary Submit, Cancel and ambiguous decisions", async (t) => {
  const { client, reply, writes } = await setup(t)
  const { ticket } = reply.question
  for (const action of [
    { outcome: "answered", answers: [{ question: 0, options: [0] }] },
    { outcome: "cancelled" },
    { decision: "Allow", answers: [] },
    { decision: "allow" },
    { decision: 0 },
    { decision: "Allow once" }
  ]) {
    assert.equal((await client.answer({ ticket, ...action })).ok, false)
  }
  assert.deepEqual(writes(), [])
})

for (const [name, change] of [
  [
    "command",
    ({ detail }) => replaceQuestion(detail, { ...detail.pendingQuestion, message: "bun test" })
  ],
  [
    "navigation",
    ({ navigation }) => {
      navigation.sessions[0].actionRequiredKind = "question"
    }
  ],
  [
    "owner",
    ({ detail }) => {
      detail.items.at(-1).turnId = "other-turn"
    }
  ],
  [
    "cursor",
    ({ detail }) => {
      detail.eventCursor--
    }
  ],
  [
    "agent",
    ({ detail }) => {
      detail.session.agentSessionId = "other"
    }
  ],
  [
    "resolution",
    ({ detail }) => {
      delete detail.pendingQuestion
    }
  ]
]) {
  test("approval invalidates the offered decision after a change to " + name, async (t) => {
    const server = await setup(t)
    change(server)
    const { ticket } = server.reply.question
    assert.equal((await server.client.answer({ ticket, decision: "Allow for session" })).ok, false)
    assert.deepEqual(server.writes(), [])
    const next = await server.client.open(sessionId)
    assert.notEqual(next.question?.ticket, ticket)
    assert.equal(next.question?.continuation, undefined)
  })
}

test(
  "managed read-only mode omits commands and approval controls",
  { skip: process.platform === "win32" },
  async (t) => {
    const { reply, writes, client } = await setup(t, "read-only")
    assert.equal(reply.question, undefined)
    assert.equal(client.answer, undefined)
    assert.equal(JSON.stringify(reply).includes(message), false)
    assert.deepEqual(writes(), [])
  }
)

test(
  "managed approvals stay locked after a lost response",
  { skip: process.platform === "win32" },
  async (t) => {
    const { reply, writes, respond, client } = await setup(t, "interactive")
    respond({ disconnect: true }, { request: permissionId })
    const input = { ticket: reply.question.ticket, decision: "Deny" }
    assert.equal((await client.answer(input)).reason, "uncertain")
    assert.equal((await client.open(sessionId)).question_status, "uncertain")
    assert.equal((await client.answer(input)).ok, false)
    assert.equal(writes().length, 1)
  }
)

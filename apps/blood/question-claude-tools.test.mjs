import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId, setSession } from "./delivery-fixture.mjs"
import { page } from "./question-fixture.mjs"
import { permissionId, questionServer, replaceQuestion } from "./question-server.mjs"
import { projectQuestion } from "./question.mjs"
import { managedClient, worktree } from "./worktree.mjs"

function tool(name = "Bash", message = "Ran bun test") {
  return {
    sessionUpdate: "question",
    serverId: "local",
    questionId: permissionId,
    message,
    questions: [
      {
        header: "Permission",
        id: "approval",
        isApproval: true,
        allowsOther: false,
        question: "Allow " + name + "?",
        options: [{ label: "Allow" }, { label: "Deny" }]
      }
    ]
  }
}

function detail(pending = tool()) {
  const d = page(undefined, "claude-code")
  d.session.actionRequiredKind = "approval"
  replaceQuestion(d, pending)
  return d
}

async function ask(t, mode) {
  const managed = !!mode && process.platform !== "win32"
  const server = await questionServer(t, { managed })
  setSession(server, { harnessId: "claude-code", actionRequiredKind: "approval" })
  server.detail.items.at(-1).turnId = "81d58fed-b146-4d29-a098-21f1dab7a01b"
  replaceQuestion(server.detail, tool())
  let client
  if (managed) client = await managedClient(server.home, mode)
  else client = await worktree(server.root, { live: mode !== "read-only" })
  t.after(() => client.close())
  const reply = await client.open(sessionId)
  return { ...server, client, reply }
}

test("Claude permissions show the actual tool name, summarized provider message and exactly two choices", () => {
  for (const [name, summary] of [
    ["Read", "Read Guide.swift"],
    ["Edit", "Edited Guide.swift"],
    ["MultiEdit", "Edited package.json"],
    ["Write", "Wrote Notes.md"],
    ["Bash", "Ran pwd"],
    ["Bash", "Ran bun test apps/blood"],
    ["Bash", "Ran " + "echo ".repeat(15) + "hello"],
    ["Agent", "Agent: Review the branch"],
    ["WebSearch", "Searched for Pine"],
    ["WebFetch", "Fetched https://example.org/articles/guide"],
    ["Glob", "Glob"]
  ]) {
    const input = detail(tool(name, summary))
    const view = projectQuestion(input)
    assert.deepEqual(
      view?.wire,
      {
        claude_tool: true,
        message: summary,
        questions: [
          {
            header: "Permission",
            question: "Allow " + name + "?",
            multi_select: false,
            allows_other: false,
            options: [
              { label: "Allow", hint: "" },
              { label: "Deny", hint: "" }
            ]
          }
        ]
      },
      name + " " + summary
    )
    assert.equal(view.extendsRequest(input), false)
    for (const decision of ["Allow", "Deny"])
      assert.deepEqual(view.answer(input, { decision }), {
        questionId: permissionId,
        body: { outcome: "answered", answers: { approval: { answers: [decision] } } }
      })
    for (const bad of [
      { decision: "Allow for session" },
      { decision: "allow" },
      { decision: "Allow", note: "extra" },
      { outcome: "cancelled" }
    ])
      assert.equal(view.answer(input, bad), undefined)
  }
})

test("Claude tools cannot be confused with other harnesses, setups, plans or ordinary questions", () => {
  const variations = [
    (d) => {
      d.session.harnessId = "codex"
    },
    (d) => {
      d.session.actionRequiredKind = "question"
    },
    (d) => {
      d.session.pendingPlanApproval = true
    },
    (d) => {
      d.items.at(-1).turnId = "foreign"
    },
    (d) => {
      d.pendingQuestion.serverId = "elsewhere"
    },
    (d) => {
      d.pendingQuestion.questionId = "other"
    },
    (d) => {
      d.pendingQuestion.context = {}
    },
    (d) => {
      d.pendingQuestion.autoResolutionMs = 30000
    },
    (_d, q) => {
      q.header = "Command"
    },
    (_d, q) => {
      q.id = "exit_plan_mode"
    },
    (_d, q) => {
      q.isApproval = false
    },
    (_d, q) => {
      q.options.reverse()
    },
    (_d, q) => {
      q.allowsOther = true
    },
    (_d, q) => {
      q.options.push({ label: "Allow for session" })
    },
    (_d, q) => {
      q.isSecret = true
    },
    (_d, q) => {
      q.options[0].description = "Confirm"
    },
    (_d, q) => {
      q.question = "Allow Bash?\nAllow changes?"
    }
  ]
  for (const change of variations) {
    const d = detail()
    change(d, d.pendingQuestion.questions[0])
    replaceQuestion(d, d.pendingQuestion)
    assert.equal(projectQuestion(d), undefined, String(change))
  }
  for (const name of [
    "AskUserQuestion",
    "ExitPlanMode",
    "secret",
    "Permissions",
    "Bash\nOther",
    "mcp__private__search"
  ])
    assert.equal(projectQuestion(detail(tool(name, name))), undefined, name)
})

test("Claude tool summaries omit hidden and sensitive context and cannot claim a different tool", () => {
  for (const [name, value] of [
    ["Bash", "Ran " + "echo ".repeat(15) + "helloA"],
    ["Bash", "Ran " + "a".repeat(80)],
    ["Bash", "Ran test\nand more"],
    ["Bash", "Ran ls ..."],
    ["Bash", "Ran api_key"],
    ["Edit", "Edited .env"],
    ["Edit", "Edited notes/\u202eDraft"],
    ["Read", "Wrote settings.json"],
    ["Read", "Read key.pem"],
    ["Read", "Read secret.json"],
    ["Read", "Read /tmp/Guide.swift"],
    ["Agent", "Agent: <codevisor-hidden>x"],
    ["WebFetch", "Fetched https://a:b@example.org/"],
    ["WebFetch", "Fetched https://example.org/?token=s"],
    ["WebFetch", "Fetched http://localhost/"],
    ["Bash", "Ran echo \u200b"]
  ])
    assert.equal(projectQuestion(detail(tool(name, value))), undefined, name + " " + value)
})

for (const decision of ["Allow", "Deny"]) {
  test(
    "Claude " + decision + " submits once and has no next permission while awaiting resolution",
    async (t) => {
      const { client, reply, writes, respond, bodies } = await ask(t)
      assert.equal(reply.question?.claude_tool, true)
      assert.equal(reply.ticket, undefined)
      assert.deepEqual(writes(), [])
      const input = { ticket: reply.question.ticket, decision }
      respond(
        { status: 202, body: { questionId: permissionId, outcome: "answered" } },
        { request: permissionId }
      )
      const pair = await Promise.all([client.answer(input), client.answer(input)])
      assert.equal(pair.filter((a) => a.ok).length, 1)
      assert.equal((await client.open(sessionId)).question_status, "accepted")
      assert.deepEqual(writes(), [
        "POST /v1/sessions/" + sessionId + "/questions/" + permissionId + "/answer"
      ])
      const { clientActionId, ...body } = bodies[0]
      assert.match(clientActionId, /^[0-9a-f-]{36}$/)
      assert.deepEqual(body, {
        outcome: "answered",
        answers: { approval: { answers: [decision] } }
      })
    }
  )
}

test("a changed Claude summary, owner, provider or event cursor revokes a prior decision", async (t) => {
  for (const mutate of [
    (s) => replaceQuestion(s.detail, tool("Bash", "Ran bun run check")),
    (s) => {
      s.detail.items.at(-1).turnId = "7dd0d3ab-729a-4473-93cc-f3cbe26d4a5c"
    },
    (s) => setSession(s, { harnessAccountId: "new" }),
    (s) => {
      s.detail.eventCursor--
    },
    (s) => {
      s.detail.items.at(-1).interactions[0].answer = { outcome: "cancelled" }
    }
  ]) {
    const s = await ask(t)
    const { ticket } = s.reply.question
    mutate(s)
    assert.equal((await s.client.answer({ ticket, decision: "Allow" })).ok, false)
    assert.deepEqual(s.writes(), [])
  }
})

test("an uncertain Claude permission is not retried", async (t) => {
  const s = await ask(t)
  const { ticket } = s.reply.question
  s.respond({ disconnect: true }, { request: permissionId })
  assert.equal((await s.client.answer({ ticket, decision: "Allow" })).ok, false)
  assert.equal((await s.client.answer({ ticket, decision: "Allow" })).ok, false)
  assert.equal(s.writes().length, 1)
})

test("read-only sessions cannot see or answer a Claude permission", async (t) => {
  const s = await ask(t, "read-only")
  assert.equal(s.reply.question, undefined)
  assert.equal(JSON.stringify(s.reply).includes("Ran bun test"), false)
  assert.deepEqual(s.writes(), [])
})

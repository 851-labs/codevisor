import assert from "node:assert/strict"
import { test } from "node:test"

import {
  claudeId as uuid,
  cancel,
  pick,
  submit,
  first,
  owner,
  interaction,
  choice,
  detail,
  claudeForm as claude,
  changeSpec,
  refuses
} from "./question-fixture.mjs"
import { projectQuestion } from "./question.mjs"

test("Claude architecture choices round-trip original labels and ordered multiple picks", () => {
  const page = claude([
    {
      ...choice("question_0"),
      header: "Auth",
      question: "Which auth method?",
      options: [{ label: "JWT (Recommended)", description: "Stateless" }, { label: "Sessions" }]
    },
    {
      ...choice("question_1"),
      question: "Which platforms?",
      multiSelect: true,
      options: [{ label: "Web" }, { label: "iOS" }, { label: "Android" }]
    }
  ])
  const offer = projectQuestion(page)
  assert.deepEqual(offer.wire.questions[0], {
    header: "Auth",
    question: "Which auth method?",
    multi_select: false,
    allows_other: true,
    options: [
      { label: "JWT (Recommended)", hint: "Stateless" },
      { label: "Sessions", hint: "" }
    ]
  })
  assert.equal(offer.wire.questions[1].multi_select, true)
  assert.deepEqual(offer.answer(page, submit(pick(1, 2, 0), pick(0, 0))), {
    questionId: uuid,
    body: {
      outcome: "answered",
      answers: {
        question_0: { answers: ["JWT (Recommended)"] },
        question_1: { answers: ["Web", "Android"] }
      }
    }
  })
})

test("Claude answers must map uniquely back to the original question strings", () => {
  const page = claude([choice("question_0"), { ...choice("question_1"), question: "Which theme?" }])
  for (const change of [
    { question: "Which layout?" },
    { question: "constructor" },
    { id: "layout" },
    { id: "question_0" },
    { id: "question_01" },
    { allowsOther: false },
    { multiSelect: false }
  ]) {
    refuses(page, (next) => changeSpec(next, change, 1), JSON.stringify(change))
  }
  refuses(page, (next) => (next.pendingQuestion.autoResolutionMs = 1000), "timeout")
  refuses(page, (next) => (owner(next).turnId = "not-a-native-turn"), "foreign turn")
  refuses(
    page,
    (next) => {
      next.pendingQuestion.questionId = interaction(next).id = "tool-use-id"
    },
    "unrelated tool ID"
  )
})

test("Claude keeps original increasing indices when filtering invalid prompt entries", () => {
  const page = claude([choice("question_2"), { ...choice("question_4"), question: "Which theme?" }])
  const draft = projectQuestion(page)
  assert.deepEqual(draft.answer(page, submit(pick(1, 1))).body.answers, {
    question_4: { answers: ["Grid"] }
  })
  refuses(page, (next) => changeSpec(next, { id: "question_1" }, 1), "reversed order")
})

test("developer questions preserve literal file names, protocol names and options", () => {
  const page = detail([
    {
      ...choice("project_format"),
      header: "package.json",
      question: "Use HTTP/2 or TCP/IP?",
      options: [{ label: "--format=json", description: "Edit tsconfig.json." }, { label: "Skip" }]
    }
  ])
  const offer = projectQuestion(page)
  assert.deepEqual(offer.wire.questions[0], {
    header: "package.json",
    question: "Use HTTP/2 or TCP/IP?",
    multi_select: false,
    allows_other: true,
    options: [
      { label: "--format=json", hint: "Edit tsconfig.json." },
      { label: "Skip", hint: "" }
    ]
  })
  assert.doesNotMatch(JSON.stringify(offer.wire), /project_format/)
  assert.deepEqual(offer.answer(page, submit(pick(0, 0))).body.answers, {
    project_format: { answers: ["--format=json"] }
  })
})

test("timed Codex questions keep provider keys and permit programming terms without exposing routing", () => {
  const labels = [
    "Node.js",
    "Next.js (Recommended)",
    "Vue.js",
    "C#",
    "F#",
    ".NET 8",
    "ASP.NET Core",
    "C++",
    "C/C++",
    "C#/.NET",
    "CI/CD",
    "UI/UX",
    "snake_case",
    "OAuth 2.0",
    "JWT"
  ]
  const page = detail(
    [
      {
        ...choice("auth_method"),
        question: "Which authentication strategy?",
        options: labels.map((label) => ({ label, description: "Build with Node.js and C#." })),
        allowsOther: false
      },
      { ...choice("scope"), question: "What scope?", options: [] }
    ],
    { autoResolutionMs: 30_000 }
  )
  const offer = projectQuestion(page)
  assert.equal(offer.wire.message, "")
  assert.deepEqual(
    offer.wire.questions[0].options.map((option) => option.label),
    labels
  )
  assert.doesNotMatch(
    JSON.stringify(offer),
    /auth_method|call:layout|native-thread|autoResolutionMs/
  )
  assert.deepEqual(offer.answer(page, submit(pick(0, 1), { ...pick(1), other: "  CI/CD  " })), {
    questionId: "call:layout/2?view=1",
    body: {
      outcome: "answered",
      answers: {
        auth_method: { answers: ["Next.js (Recommended)"] },
        scope: { answers: ["CI/CD"] }
      }
    }
  })
  assert.equal(offer.answer(page, submit(pick(0, 1, 2))), undefined)
  assert.equal(offer.answer(page, submit({ ...pick(0), other: "Other" })), undefined)
})

test("an ordinary Codex request supports skipped pages and explicit cancellation", () => {
  const page = detail(
    [choice(), { ...choice("platform"), question: "Which platform?\nPick one.", options: [] }],
    { questionId: "call-a" }
  )
  const offer = projectQuestion(page)
  assert.deepEqual(offer.answer(page, submit({ ...pick(1), other: "Web" })), {
    questionId: "call-a",
    body: {
      outcome: "answered",
      answers: { platform: { answers: ["Web"] } }
    }
  })
  assert.deepEqual(offer.answer(page, cancel), { questionId: "call-a", body: cancel })
})

test("Codex elicitation messages block even bland enum forms and empty messages", () => {
  const page = detail([{ ...choice(), allowsOther: false }], { questionId: uuid })
  const offer = projectQuestion(page)
  assert.deepEqual(offer.answer(page, first), {
    questionId: uuid,
    body: { outcome: "answered", answers: { layout: { answers: ["List"] } } }
  })
  for (const message of ["Pick one.", "", "Service needs input to continue."]) {
    refuses(
      page,
      (next) => {
        next.pendingQuestion.message = message
        interaction(next).payload.message = message
      },
      "MCP message " + message
    )
  }
  refuses(page, (next) => (interaction(next).payload.message = ""), "interaction-only message")
  refuses(page, (next) => (next.pendingQuestion.message = ""), "pending-only message")
})

test("ordinary events require a native harness, server, agent, and a unique unanswered tail", () => {
  const page = detail()
  for (const harnessId of ["claude", "pi", "cursor", "opencode", "acp", "muse-code", "unknown"]) {
    refuses(page, (next) => (next.session.harnessId = harnessId), harnessId)
  }
  for (const key of ["agentSessionId", "workspaceId", "checkoutId", "cwd"]) {
    refuses(page, (next) => delete next.session[key], key)
  }
  refuses(page, (next) => delete next.pendingQuestion.serverId, "missing server")
  refuses(page, (next) => (next.pendingQuestion.serverId = "elsewhere"), "wrong server")
  refuses(page, (next) => delete owner(next).turnId, "unbound turn")
  refuses(page, (next) => (next.items[0].turnId = owner(next).turnId), "ambiguous turn")
  refuses(page, (next) => (interaction(next).answer = { outcome: "replied" }), "already resolved")
  refuses(page, (next) => owner(next).interactions.push(interaction(next)), "duplicate")
  refuses(
    page,
    (next) => (interaction(next).payload.questions[0].question = "Changed?"),
    "mismatch"
  )
  refuses(
    page,
    (next) => {
      next.items.push({ ...next.items[0], id: "newer", sequence: 3 })
      next.conversation.push({ ...next.conversation[0], id: "newer" })
    },
    "later prompt"
  )
})

test("an ended assistant section can await input but parked and terminal turns cannot", () => {
  for (const page of [detail(), claude()]) {
    refuses(page, (next) => (next.updateGate = {}), "update gate")
    refuses(page, (next) => (next.autoResume = {}), "auto resume")
    refuses(page, (next) => (next.session.actionRequiredKind = "approval"), "permission request")
    refuses(page, (next) => (next.session.sidebarState = "idle"), "idle")
    refuses(page, (next) => (next.hasNewer = true), "older window")
    for (const terminal of [
      { stopKind: "pausedForUpdate", stopReason: "cancelled" },
      { stopKind: "interrupted", stopReason: "end_turn" },
      { stopKind: "pausedForUpdate" },
      { stopKind: "interrupted" },
      { stopReason: "end_turn" },
      { stopDetail: "Stopped" },
      { retryable: true }
    ]) {
      refuses(page, (next) => Object.assign(owner(next), terminal), JSON.stringify(terminal))
    }
    refuses(
      page,
      (next) => {
        owner(next).isGenerating = next.conversation.at(-1).isGenerating = true
      },
      "open section"
    )
  }
})

test("a native permission card is rejected even with a stale ordinary question status", () => {
  const page = detail([choice()], { questionId: uuid })
  refuses(
    page,
    (next) =>
      changeSpec(next, {
        id: "approval",
        header: "Permissions",
        question: "Grant the requested permissions?",
        allowsOther: false,
        isApproval: true,
        options: [{ label: "Allow" }, { label: "Deny" }]
      }),
    "Codex permissions"
  )
  refuses(
    claude(),
    (next) =>
      changeSpec(next, {
        id: "exit_plan_mode",
        header: "Plan",
        question: "Ready to implement this plan?",
        allowsOther: false,
        isApproval: true,
        options: [{ label: "Implement plan" }, { label: "Keep planning" }]
      }),
    "Claude plan approval"
  )
})

test("a fresh offer cannot authorize answers or dismissal after rebinding the turn or request", () => {
  const page = detail()
  const offer = projectQuestion(page)
  page.eventCursor++
  page.session.title = "New title"
  owner(page).revision++
  assert.equal(offer.matches(page), true)
  for (const change of [
    (next) => (owner(next).turnId = "another-turn"),
    (next) => (next.session.agentSessionId = "another-agent"),
    (next) => (next.session.harnessAccountId = "another-account"),
    (next) => (next.pendingQuestion.autoResolutionMs = 4000),
    (next) => changeSpec(next, { id: "other-layout" }),
    (next) => changeSpec(next, { options: [{ label: "Tiles" }] })
  ]) {
    const fresh = structuredClone(page)
    change(fresh)
    assert.ok(projectQuestion(fresh))
    assert.equal(offer.matches(fresh), false)
    assert.equal(offer.answer(fresh, first), undefined)
    assert.equal(offer.answer(fresh, cancel), undefined)
  }
})

test("a non-native field or permission on a later page removes the entire offer", () => {
  const page = detail([choice(), choice("theme")])
  for (const change of [
    { isSecret: true },
    { isSecret: false },
    { isApproval: true },
    { isApproval: false },
    { presentation: "computerUsePermissions" },
    { presentation: "pluginSetup" },
    { pluginSetup: {} },
    { id: "exit_plan_mode" },
    { id: "permission" },
    { id: "approval" },
    { id: "api_key" },
    { id: "mcp_input" },
    { multiSelect: true },
    { options: [{ label: "List", id: "one" }] }
  ]) {
    refuses(page, (next) => changeSpec(next, change, 1), JSON.stringify(change))
  }
  refuses(
    page,
    (next) => {
      next.pendingQuestion.questionId = interaction(next).id = "browser-setup:call"
    },
    "automation"
  )
})

test("technical labels do not admit credential requests, approvals, hidden data or destinations", () => {
  const page = detail()
  const offer = projectQuestion(page)
  for (const value of [
    "Enter your JWT",
    "Paste your OAuth code",
    "Paste your key",
    "API_KEY",
    "Private key",
    "Enter your SSN",
    "Social security number",
    "123-45-6789",
    "One-time code",
    "Password",
    "Client secret",
    "Access token",
    "ghp_example",
    "ＰＩＮ",
    "Please authorize this command",
    "Can I grant access?",
    "May I run this command?",
    "MCP server",
    "codevisor_event",
    "Node.js.example.test",
    "package.json.example.test",
    "/tmp/package.json",
    "tsconfig.json:443",
    "package.json/secret",
    "--token=value",
    "--format=json.token",
    "--format=json.example",
    "HTTP/2/private",
    "Can I edit package.json?",
    "host.test",
    "C# [Guide](target)",
    "/tmp/file",
    "A _word_"
  ]) {
    for (const change of [
      { header: value },
      { question: value },
      { options: [{ label: value }] },
      { options: [{ label: "List", description: value }] }
    ]) {
      refuses(page, (next) => changeSpec(next, change), JSON.stringify(change))
    }
    assert.equal(offer.answer(page, submit({ ...pick(0), other: value })), undefined, value)
  }
})

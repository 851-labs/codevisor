import assert from "node:assert/strict"
import { test } from "node:test"

import { cancel, submit, pick, pending, claude, page } from "./question-fixture.mjs"
import { projectQuestion } from "./question.mjs"
const asyncId = '["request_user_input_async","call-7",0]'

test("a privacy signal or an unknown field anywhere on the display path vetoes the entire card", () => {
  assert.ok(projectQuestion(page()))
  const locations = [
    (d) => d,
    (d) => d.session,
    (d) => d.items[0],
    (d) => d.conversation[0],
    (d) => d.items[0].interactions[0],
    (d) => d.items[0].interactions[0].payload,
    (d) => d.pendingQuestion,
    (d) => d.pendingQuestion.questions[1],
    (d) => d.pendingQuestion.questions[1].options[2]
  ]
  for (const locate of locations) {
    for (const field of [
      { hidden: true },
      { isVisible: false },
      { visibility: "private" },
      { isPrivate: true },
      { audience: ["assistant"] },
      { annotations: { audience: ["tool"] } },
      { meta: { partial: true } },
      { _meta: { codevisorSubagent: {} } },
      { metadata: { visible: false } },
      { truncated: true },
      { channel: "analysis" },
      { parentToolCallId: "parent" },
      { futureField: null }
    ]) {
      const detail = page()
      Object.assign(locate(detail), field)
      assert.equal(projectQuestion(detail), undefined, Object.keys(field)[0])
    }
  }
})

test("mixed private, approval, plan and setup requests are never partially exposed", () => {
  assert.ok(projectQuestion(page()))
  for (const change of [
    { isSecret: true },
    { isSecret: false },
    { isSecret: null },
    { isSecret: "false" },
    { isApproval: true },
    { isApproval: false },
    { isApproval: 0 },
    { backOptionLabel: "Back" },
    { pluginSetup: {} },
    ...["pluginSetup", "browserExtensionWaiting", "computerUsePermissions", "iosInstall", null].map(
      (presentation) => ({ presentation })
    ),
    ...[
      "approval",
      "permission",
      "exit_plan_mode",
      "grok_exit_plan_mode",
      "cursor_create_plan",
      "computer_use_permissions",
      "ios_setup",
      "browser_preference",
      "api_key",
      "password"
    ].map((id) => ({ id }))
  ]) {
    const request = pending()
    Object.assign(request.questions[1], change)
    assert.equal(projectQuestion(page(request)), undefined, JSON.stringify(change))
  }
  for (const questionId of ["browser-setup:1", "plugin-setup:2", "codex-plan-approval"]) {
    assert.equal(projectQuestion(page({ ...pending(), questionId })), undefined)
  }
})

test("all prose, labels and hints reject markup, destinations, internal data and secret prompts", () => {
  assert.ok(projectQuestion(page()))
  const edits = [
    (p, value) => (p.questions[1].header = value),
    (p, value) => (p.questions[1].question = value),
    (p, value) => (p.questions[1].options[0].label = value),
    (p, value) => (p.questions[1].options[0].description = value)
  ]
  for (const text of [
    "Use <Codevisor-event>details",
    "Tag &amp;lt; / CODEVISOR-quote",
    "Start <codev",
    "&#x3c;codevisor-event",
    "％253Ccodevisor-event",
    "＜codevisor-quote＞",
    "<co**de**visor-event>",
    "<b>Use this</b>",
    "A **bold** choice",
    "A _word_",
    "\x60code\x60",
    "~~old~~",
    "# Title",
    "[Guide](target)",
    "[[Read](one)](two)",
    "[label](one(two(three)))",
    "[ref]: destination",
    "![picture](source)",
    "Text ](target)",
    "［label］（target）",
    "file:///path",
    "https://example.test",
    "host.test",
    "javascript:alert(1)",
    "user@example.test",
    "/tmp/example",
    "Metadata: value",
    "rawInput: value",
    "sessionId: example",
    "Internal only",
    "127.0.0.1",
    "codevisorSubagent: helper",
    "sessionUpdate: question",
    "messageId: example",
    "pluginSetup",
    "Enter your API key",
    "Secret phrase",
    "Access token",
    "Bearer example",
    "Ｐａｓｓｗｏｒｄ",
    "Verification code",
    "Paste your credentials",
    "Plugin setup",
    "Implement plan",
    "Allow for session",
    "Quiet\u202e text",
    "A\u200bB",
    "A\0B",
    "A\ud800B",
    "A\u2028B",
    "  ",
    null,
    { text: "safe" }
  ]) {
    for (const edit of edits) {
      const request = pending()
      edit(request, text)
      assert.equal(projectQuestion(page(request)), undefined, JSON.stringify(text))
    }
  }
})

test("required fields, IDs, choices and booleans must be unambiguous JSON values", () => {
  assert.ok(projectQuestion(page()))
  for (const change of [
    { message: "Choose the next steps." },
    { message: "" },
    { sessionUpdate: "question_resolved" },
    { questions: [] },
    { questions: [null] },
    { questions: {} },
    { answer: null },
    { autoResolutionMs: -1 },
    { autoResolutionMs: "1" }
  ]) {
    assert.equal(projectQuestion(page({ ...pending(), ...change })), undefined)
  }
  for (const id of [
    "",
    " ",
    "x\0y",
    "a\ud800",
    "..",
    "constructor",
    "__proto__",
    "toString",
    "prototype",
    "<codevisor-quote>",
    "x".repeat(1025),
    1,
    null
  ]) {
    const request = pending()
    assert.equal(projectQuestion(page({ ...request, questionId: id })), undefined)
    request.questions[1].id = id
    assert.equal(projectQuestion(page(request)), undefined)
  }
  for (const change of [
    { id: asyncId },
    { id: "view" },
    { question: "" },
    { allowsOther: null },
    { multiSelect: 1 },
    { multiSelect: true },
    { multiSelect: false },
    { options: [], allowsOther: false },
    { options: ["yes"] },
    { options: [null] },
    { options: [{ label: "" }] },
    { options: [{ label: "Other" }] },
    { options: [{ label: "One" }, { label: "one" }] },
    { options: [{ label: "Café" }, { label: "Cafe\u0301" }] },
    {
      options: [
        { label: "One", id: "a" },
        { label: "Two", id: "a" }
      ]
    },
    { options: [{ label: "One", id: {} }] },
    { options: [{ label: "One", description: false }] }
  ]) {
    const request = pending()
    Object.assign(request.questions[1], change)
    assert.equal(projectQuestion(page(request)), undefined, JSON.stringify(change))
  }
  const request = pending()
  delete request.questions[1].allowsOther
  assert.equal(projectQuestion(page(request)), undefined)
})

test("hidden properties, sparse arrays, side fields and accessors cannot supply a choice", () => {
  assert.ok(projectQuestion(page()))
  for (const change of [
    (options) => delete options[0],
    (options) => (options.metadata = { private: true }),
    (options) => Object.defineProperty(options[0], "hidden", { value: true }),
    (options) => Object.setPrototypeOf(options[0], { private: true }),
    (options) => Object.defineProperty(options[0], "label", { get: () => assert.fail("getter") }),
    (options) => Object.defineProperty(options, "1", { get: () => assert.fail("getter") })
  ]) {
    const request = pending()
    change(request.questions[0].options)
    assert.equal(projectQuestion(page(request)), undefined)
  }
})

test("question, option and UTF-8 byte bounds reject the full request without truncation", () => {
  const request = pending()
  request.questions[0].options[0].label = "é ".repeat(85) + "x"
  assert.equal(projectQuestion(page(request)).wire.questions[0].options[0].label.length, 171)
  request.questions[0].options[0].label += "y"
  assert.equal(projectQuestion(page(request)), undefined)

  const spec = pending().questions[2]
  const questions = Array.from({ length: 17 }, (_, i) => ({ ...spec, id: String(i) }))
  assert.ok(projectQuestion(page({ ...pending(), questions: questions.slice(0, 16) })))
  assert.equal(projectQuestion(page({ ...pending(), questions })), undefined)
  const options = Array.from({ length: 33 }, (_, i) => ({ label: "Choice " + i }))
  assert.ok(
    projectQuestion(page({ ...pending(), questions: [{ ...spec, options: options.slice(0, 32) }] }))
  )
  assert.equal(
    projectQuestion(page({ ...pending(), questions: [{ ...spec, options }] })),
    undefined
  )
  const many = questions.slice(0, 8).map((q) => ({
    ...q,
    options: options
      .slice(0, 10)
      .map((o) => ({ ...o, description: "Long hint ".repeat(90) + "end" }))
  }))
  assert.ok(projectQuestion(page({ ...pending(), questions: many.slice(0, 6) })))
  assert.equal(projectQuestion(page({ ...pending(), questions: many })), undefined)
})

test("only unique in-range integer indices are accepted, with no fallback to client labels", () => {
  const detail = claude()
  const offer = projectQuestion(detail)
  assert.deepEqual(offer.answer(detail, submit(pick(1, 2, 0))).body.answers, {
    question_1: { answers: ["Lint", "Docs"] }
  })
  for (const bad of [-1, 3, 0.5, NaN, Infinity, 2 ** 53, null, false, "0", [], {}, "Lint"]) {
    assert.equal(offer.answer(detail, submit(pick(bad, 0))), undefined)
    assert.equal(offer.answer(detail, submit(pick(1, bad))), undefined)
  }
  const good = pick(1, 0)
  for (const action of [
    null,
    {},
    { outcome: "replied" },
    { outcome: "answered", answers: { question_1: ["Lint"] } },
    { ...cancel, answers: [] },
    { ...cancel, clientActionId: "forged" },
    submit(),
    submit(good, good),
    submit(pick(1, 0, 0)),
    submit(pick(0, 0, 1)),
    submit(pick(0)),
    submit(good, pick(2, 0)),
    submit({ ...good, id: "question_1" }),
    submit({ ...good, label: "Docs" }),
    submit({ ...good, note: "unused" }),
    submit({ ...good, options: Array(1) }),
    submit({ ...good, options: null }),
    submit({ ...good, options: [1], question: asyncId })
  ]) {
    assert.equal(offer.answer(detail, action), undefined, JSON.stringify(action))
  }
})

test("Other requires permission, a nonblank bounded answer and valid single-select cardinality", () => {
  const detail = page()
  detail.pendingQuestion.questions[1].allowsOther = false
  const offer = projectQuestion(detail)
  const original = structuredClone(detail.pendingQuestion.questions)
  const action = submit(pick(1, 2), { ...pick(2), other: " Montréal " }, pick(0, 0))
  assert.deepEqual(offer.answer(detail, action), {
    questionId: "request:7/part",
    body: {
      outcome: "answered",
      answers: {
        view: { answers: ["List (recommended)"] },
        checks: { answers: ["Docs"] },
        city: { answers: ["Montréal"] }
      }
    }
  })
  assert.deepEqual(detail.pendingQuestion.questions, original)
  assert.equal(offer.answer(detail, submit(pick(1, 2, 0))), undefined)
  for (const other of ["", "\t \n", null, 1, {}, "a\0b", "<codevisor-event>", "a ".repeat(2050)]) {
    assert.equal(offer.answer(detail, submit(pick(1, 0), { ...pick(2), other })), undefined)
  }
  assert.equal(offer.answer(detail, submit({ ...pick(1), other: "Extra" })), undefined)
  assert.equal(offer.answer(detail, submit({ ...pick(0, 1), other: "Extra" })), undefined)
})

test("combined Other answers must fit as a single request without clipping any entry", () => {
  const spec = pending().questions[2]
  const questions = Array.from({ length: 9 }, (_, i) => ({ ...spec, id: String(i) }))
  const detail = page({ ...pending(), questions })
  const offer = projectQuestion(detail)
  const other = "word ".repeat(800) + "end"
  const answers = questions.map((_, question) => ({ question, options: [], other }))
  assert.deepEqual(offer.answer(detail, submit(answers[0])).body.answers, {
    0: { answers: [other] }
  })
  assert.equal(offer.answer(detail, submit(...answers)), undefined)
})

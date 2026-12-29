import assert from "node:assert/strict"
import { join, resolve } from "node:path"
import { test } from "node:test"

import { archivedConversation, conversation } from "./conversation.mjs"
import { fileLinks } from "./links.mjs"

const session = {
  id: "chat",
  serverId: "server",
  projectId: "project",
  workspaceId: "workspace",
  createdAt: "start"
}
const archive = { ...session, isArchived: true, archivedAt: "later", agentSessionId: "agent" }
const source = "79e4d51c-ffc4-499e-aa84-7c76a899d81e"
const header = "| Permission | Review |\n| :--- | ---: |\n"
const target = "internal/Permissions.swift#L42"
const row = "| Read \\| Write | Check [**access** rules](" + target + ") today |"

function answer(text, isGenerating = false) {
  return {
    sessionId: session.id,
    id: source,
    role: "assistant",
    phase: "final",
    text,
    isGenerating
  }
}

test("overflow links never register or displace the 64th visible file", () => {
  const root = resolve("example")
  const reports = Array.from({ length: 62 }, (_, i) => `reports/audit-${i + 1}.md`)
  const text = [
    reports.map((file, i) => `[Audit ${i + 1}](${file})`).join(", "),
    "",
    header + row + " [Draft](internal/Draft.md) |",
    "| Execute | [Policy](docs/Policy.md) |",
    "",
    "[Appendix](docs/Appendix.md)"
  ].join("\n")
  const { lines } = conversation(session, { session, items: [answer(text)] })
  const registered = []
  const links = fileLinks(root, lines, (path) => {
    registered.push(path)
    return path
  })
  assert.deepEqual(registered, [
    ...reports.map((file) => join(root, file)),
    join(root, "internal", "Permissions.swift"),
    join(root, "docs", "Policy.md")
  ])
  assert.deepEqual(
    links.map(({ href }) => href),
    [...reports, target, "docs/Policy.md"]
  )
})

function stream(text) {
  return conversation(session, { session, items: [answer(text, true)] }, { streaming: true }).lines
}

function archived(text) {
  return archivedConversation(archive, { session: archive, items: [answer(text)] })
}

test("stream and archive preserve escaped table pipes and show only formatted file labels", () => {
  const text = header + row + "\n| Execute | [Policy](docs/Policy.md) |"
  const visible = header + "| Read \\| Write | Check **access** rules today |\n| Execute | Policy |"
  assert.deepEqual(stream(text), [
    { user: false, text: visible, seconds: -1, message: source, streaming: true }
  ])
  assert.deepEqual(archived(text), [{ user: false, text: visible, seconds: -1 }])
})

test("an escaped table pipe cannot expose an unfinished file destination", () => {
  const start = header + row + "\n| Execute | [Policy]("
  const path = "internal/Execution.md"
  for (let length = 0; length <= path.length; length++) {
    const text = start + path.slice(0, length)
    assert.deepEqual(stream(text), [], text)
    assert.deepEqual(archived(text), [], text)
  }
})

test("quotes match rendered table cells and reject markup, targets and overflow", () => {
  const text = header + row + " Draft exception |\n| Execute | **Pending** approval |"
  const visible = ["Read | Write", "Pending approval", "Check access rules today"]
  const hidden = ["Read \\| Write", "**Pending** approval", target, "Draft exception"]
  const tags = [...visible, ...hidden].map(
    (words) => `<codevisor-quote role="assistant" message="${source}">${words}</codevisor-quote>`
  )
  const reply = { sessionId: session.id, role: "user", isGenerating: false, text: tags.join(" ") }
  const { lines } = conversation(session, { session, items: [answer(text), reply] })
  const { quotes } = lines[1]
  assert.deepEqual(
    quotes.map(({ label }) => label),
    [...visible, ...hidden]
  )
  for (const mark of quotes) assert.equal(mark.source, source)
  for (const mark of quotes.slice(0, visible.length)) {
    assert.equal(mark.truncated, undefined, mark.label)
  }
  for (const mark of quotes.slice(visible.length)) {
    assert.equal(mark.truncated, true, mark.label)
    assert.equal(mark.excerpt, undefined, mark.label)
  }
})

test("escaped pipes in prose or a code fence cannot broaden the stream exception", () => {
  for (const extra of [
    "before \\| after",
    "~~~md\n" + header + row + "\n~~~",
    "Use \\[untrusted](hidden.md)",
    "## Header \\| before"
  ]) {
    assert.deepEqual(stream(header + row + "\n\n" + extra), [])
  }
  const shown = stream((header + row).replaceAll("\n", "\r\n"))
  assert.equal(shown.length, 1)
  assert.ok(shown[0].text.includes("Read \\| Write"))
  assert.equal(shown[0].text.includes(target), false)
})

test("only complete cells can register file links on a CRLF page with a code fence", () => {
  const text = [
    "~~~md",
    header + row,
    "~~~",
    "A | B",
    "- | -",
    "a | [shown](shown.md) | [hidden](hidden.md)",
    "[first | broken](invalid.md)",
    "",
    "[outside](end.md)"
  ]
    .join("\n")
    .replaceAll("\n", "\r\n")
  const paths = fileLinks(resolve("example"), [{ user: false, text }], (file) => file)
  assert.deepEqual(
    paths.map((item) => item.href),
    ["shown.md", "end.md"]
  )
})

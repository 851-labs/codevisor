import assert from "node:assert/strict"
import { test } from "node:test"

import { archivedConversation, conversation } from "./conversation.mjs"
import { parseTable } from "./markdown-table.mjs"

const session = {
  id: "chat",
  serverId: "server",
  projectId: "project",
  workspaceId: "workspace",
  createdAt: "start"
}
const archive = { ...session, isArchived: true, archivedAt: "later", agentSessionId: "agent" }
const header = "Key|Result\n---|---\n"

function answer(text, isGenerating = false) {
  return {
    sessionId: session.id,
    id: "79e4d51c-ffc4-499e-aa84-7c76a899d81e",
    role: "assistant",
    phase: "final",
    text,
    isGenerating
  }
}

function stream(text) {
  return conversation(session, { session, items: [answer(text, true)] }, { streaming: true }).lines
}

function archived(text) {
  return archivedConversation(archive, { session: archive, items: [answer(text)] })
}

function expectTable(lines, body) {
  assert.equal(lines.length, 1)
  const rows = lines[0].text.split("\n")
  assert.deepEqual(parseTable(rows, 0), {
    cells: ["Key", "Result", ...body],
    columns: 2,
    next: rows.length
  })
}

for (const project of [stream, archived]) {
  test(project.name + " never exposes a partial destination across a cell boundary", () => {
    const start = header + "[Guide]("
    const remainder = "a|b)|FAIL"
    for (let length = 0; length < remainder.length; length++) {
      const text = start + remainder.slice(0, length)
      for (const line of project(text)) assert.doesNotMatch(line.text, /[ab]|\]\(/u, text)
    }
  })

  test(project.name + " hides both destination fragments without displacing FAIL", () => {
    const lines = project(header + "[Guide](a|b)|FAIL")
    if (lines.length === 0) return

    assert.doesNotMatch(lines[0].text, /[ab]/u)
    expectTable(lines, ["Guide", "FAIL"])
  })

  test(project.name + " keeps an escaped pipe inside the projected link label", () => {
    const lines = project(header + "[Read \\| Write](g.md)|FAIL")
    expectTable(lines, ["Read | Write", "FAIL"])
    assert.doesNotMatch(lines[0].text, /g\.md/u)
  })

  test(project.name + " never exposes the suffix of a malformed angle destination", () => {
    const start = "|File\n|---\n|[Doc](<a)"
    const suffix = "tail.md"
    for (let length = 0; length <= suffix.length; length++) {
      const text = start + suffix.slice(0, length)
      for (const line of project(text)) assert.doesNotMatch(line.text, /[<>()at]|\.md/u, text)
    }
  })

  test(project.name + " keeps a fence-like label and the following row in one table", () => {
    const lines = project(header + "[~~~](x)|OK\na|b|extra")
    expectTable(lines, ["~~~", "OK", "a", "b"])
  })
}

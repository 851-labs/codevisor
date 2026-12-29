import assert from "node:assert/strict"
import { test } from "node:test"

import { botHistory } from "./bot-history.mjs"
import { parseTable } from "./markdown-table.mjs"

const route = {
  id: "bot",
  session: "chat",
  workspace: "space",
  project: "project",
  server: "local"
}
const image = {
  fileId: "photo-1",
  name: "report.png",
  kind: "image",
  mimeType: "image/png",
  sizeBytes: 42
}
const target = "https://attachments.codevisor.invalid/photo-1?name=private"
const embedded = "![screenshot](" + target + ")"
const heading = "Evidence|Result\n:---|---:\n"

function delivered(text, sender = "bot") {
  const message = {
    id: "reply",
    sessionId: route.session,
    sequence: 1,
    createdAt: "2026-10-18T09:00:00Z",
    sender,
    text,
    attachments: [image]
  }
  const page = { messages: [message], hasMore: false, working: false }
  return botHistory(route, page, new Date(message.createdAt)).lines[0]
}

test("removing an embedded image leaves FAIL under Result in an unframed bot table", () => {
  const line = delivered(heading + embedded + "|FAIL\n" + target + "|[PASS](file:///private)")

  assert.deepEqual(parseTable(line.text.split("\n"), 0)?.cells, [
    "Evidence",
    "Result",
    "",
    "FAIL",
    "Link",
    "PASS"
  ])
  assert.deepEqual(line.files, [{ id: "", name: "report.png", image: false }])
})

test("an image outside a table does not reformat ordinary bot text", () => {
  const text = "See photo-1 " + embedded + "\n\n" + heading + "https://example.test|PASS"

  assert.equal(delivered(text).text, "See … \n\n" + heading + "https://example.test|PASS")
})

test("plain user messages and notices keep their original pipe formatting and URL rules", () => {
  const text = heading + embedded + "|FAIL\n\nhttps://example.test"

  assert.equal(delivered(text, "user").text, heading + "|FAIL\n\nhttps://example.test")
  assert.equal(delivered(text, "notice").text, heading + "|FAIL\n\nLink")
})

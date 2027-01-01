import assert from "node:assert/strict"
import test from "node:test"

import { completeNotesUrl, githubNotes } from "./github-notes.mjs"

const sha = "a".repeat(40)
const link = `([aaaaaaa](https://github.com/example/codevisor/commit/${sha}))`
const url = completeNotesUrl("https://updates.example.dev", "1.2.3-alpha.1042")

test("a change keeps one link: its pull request, or its commit when it has none", () => {
  const notes = `# Codevisor\n\n## Fixed\n\n- Keep drafts (#12) ${link}\n- Keep tabs ${link}\n`

  assert.equal(
    githubNotes(notes, url),
    `# Codevisor\n\n## Fixed\n\n- Keep drafts (#12)\n- Keep tabs ${link}\n`
  )
})

test("notes over GitHub's limit end after a whole change and link to the complete ones", () => {
  const changes = Array.from({ length: 50 }, (_, index) => `- Change ${index} (#${index + 1})`)
  const limit = 400

  const body = githubNotes(`# Codevisor\n\n${changes.join("\n")}\n`, url, limit)

  const [kept, ending] = body.split("\n\nEarlier changes are in the ")
  assert.ok(body.length <= limit)
  assert.ok(changes.includes(kept.split("\n").at(-1)))
  assert.equal(
    ending,
    "[complete notes](https://updates.example.dev/updates/v1.2.3-alpha.1042/release-notes-v1.2.3-alpha.1042.md).\n"
  )
})

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

const generator = join(import.meta.dirname, "generate-release-notes.mjs")
const [version] = readdirSync(join(import.meta.dirname, "notes")).map((name) => name.slice(0, -3))

function notesOf(channel, wanted) {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-notes-"))
  const git = (...words) => execFileSync("git", words, { cwd: folder })
  try {
    git("init", "--quiet")
    const author = ["-c", "user.name=Test", "-c", "user.email=test@example.com"]
    git(...author, "commit", "--quiet", "--allow-empty", "-m", "Keep drafts")
    const output = join(folder, "notes.md")
    const page = join(folder, "page.md")
    const words = ["--channel", channel, "--version", wanted, "--output", output]
    execFileSync(process.execPath, [generator, ...words, "--github-output", page], { cwd: folder })
    return { notes: readFileSync(output, "utf8"), page: readFileSync(page, "utf8") }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

test("a Stable release shows its summary, and the complete notes still list every change", () => {
  const summary = readFileSync(join(import.meta.dirname, "notes", `${version}.md`), "utf8").trim()
  const { notes, page } = notesOf("stable", version)
  const start = `# Codevisor ${version}\n\n${summary}\n\n`
  assert.ok(notes.startsWith(`${start}# Every change\n\n## Changed`))
  assert.match(notes, /- Keep drafts \(/)
  assert.ok(page.startsWith(`${start}Every single change is in the [complete notes](https://`))
  assert.doesNotMatch(page, /Keep drafts/)
})

test("an Alpha, and a Stable release without a summary, list the changes on both", () => {
  for (const { notes, page } of [notesOf("alpha", version), notesOf("stable", "0.0.1")])
    for (const text of [notes, page])
      assert.match(text, /^# Codevisor [\d.]+(?: Alpha)?\n\n## Changed\n\n- Keep drafts \(/)
})

test("no summary speaks of what nobody can install", () => {
  const folder = join(import.meta.dirname, "notes")
  for (const name of readdirSync(folder))
    assert.doesNotMatch(readFileSync(join(folder, name), "utf8"), /blood/i, name)
})

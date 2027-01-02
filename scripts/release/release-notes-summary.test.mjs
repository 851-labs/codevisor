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
    const words = ["--channel", channel, "--version", wanted, "--output", output]
    execFileSync(process.execPath, [generator, ...words], { cwd: folder })
    return readFileSync(output, "utf8")
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

test("a Stable release starts with its summary and still lists every change", () => {
  const summary = readFileSync(join(import.meta.dirname, "notes", `${version}.md`), "utf8").trim()
  const notes = notesOf("stable", version)
  assert.ok(
    notes.startsWith(`# Codevisor ${version}\n\n${summary}\n\n# Every change\n\n## Changed`)
  )
  assert.match(notes, /- Keep drafts \(/)
})

test("an Alpha, and a Stable release without a summary, list only the changes", () => {
  for (const notes of [notesOf("alpha", version), notesOf("stable", "0.0.1")])
    assert.match(notes, /^# Codevisor [\d.]+(?: Alpha)?\n\n## Changed\n\n- Keep drafts \(/)
})

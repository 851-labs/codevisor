import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { archivedSkillEntry, skillArchiveFiles } from "./gateway-skill-archive.js"

const folders: Array<string> = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

const deepPath = `${"references/".repeat(12)}notes.md`

const packed = (files: Record<string, string>): Uint8Array => {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-skill-archive-"))
  folders.push(folder)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(folder, path, ".."), { recursive: true })
    writeFileSync(join(folder, path), content)
  }
  return execFileSync("tar", ["-czf", "-", "-C", folder, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" }
  })
}

describe("reading a skill from its synced archive", () => {
  it("reads every file, including ones deeper than a tar name holds", () => {
    const files = skillArchiveFiles(packed({ "SKILL.md": "# Hi", [deepPath]: "deep" }))

    expect(files.get("SKILL.md")).toBe("# Hi")
    expect(files.get(deepPath)).toBe("deep")
  })

  it("lists a skill by its description and reads its instructions and files", async () => {
    const entry = archivedSkillEntry(
      "release-notes",
      packed({
        "SKILL.md":
          "---\nname: release-notes\ndescription: Use when writing release notes\n---\n\nSteps.",
        "template.md": "## Notes"
      })
    )

    expect(entry).toMatchObject({
      name: "release-notes",
      builtin: false,
      summary: "Use when writing release notes"
    })
    expect(await entry?.read()).toBe(
      "Steps.\n\nSupporting files (read one with this tool's `file` argument): template.md"
    )
    expect(await entry?.readFile?.("template.md")).toBe("## Notes")
    expect(await entry?.readFile?.("missing.md")).toBeUndefined()
  })

  it("skips an archive with no SKILL.md", () => {
    expect(archivedSkillEntry("empty", packed({ "notes.md": "x" }))).toBeUndefined()
  })
})

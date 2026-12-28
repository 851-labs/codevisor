import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

test(
  "macOS sidebar menus render the Blood catalog and preserve shortcuts, dividers and selection tags",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const catalog = await readCatalog()
    const root = await mkdtemp(join(tmpdir(), "blood-native-menu-"))
    t.after(() => rm(root, { recursive: true, force: true }))

    const env = {
      PATH: "/usr/bin:/bin",
      HOME: root,
      CFFIXED_USER_HOME: root,
      TMPDIR: root,
      CLANG_MODULE_CACHE_PATH: join(root, "modules")
    }
    const helper = join(root, "native-menu")
    const source = fileURLToPath(new URL("./test/native-menu.m", import.meta.url))
    const frameworks = ["AppKit", "Foundation", "CoreGraphics", "CoreFoundation"]
    const flags = frameworks.flatMap((name) => ["-framework", name])
    execFileSync("/usr/bin/clang", ["-fobjc-arc", source, ...flags, "-o", helper], {
      cwd: root,
      env
    })
    execFileSync(helper, [], { cwd: root, env, input: JSON.stringify(catalog) })
  }
)

async function readCatalog() {
  const source = await readFile(new URL("./mark_art.blood", import.meta.url), "utf8")
  const names = []
  const strokes = new Map()
  for (const raw of source.split("\n")) {
    const line = raw.trim()
    if (!line.startsWith('"')) continue
    if (line.includes("=>")) {
      addStroke(strokes, line)
      continue
    }

    assert.match(line, /^"[a-z0-9.-]+"(?:,\s*"[a-z0-9.-]+")*,?$/)
    names.push(...JSON.parse(`[${line.replace(/,$/, "")}]`))
  }

  assert.ok(names.length > 0, "The mark catalog is empty")
  assert.equal(strokes.size, names.length)
  assert.deepEqual(new Set(strokes.keys()), new Set(names), "Each catalog mark needs one path")
  return Object.fromEntries(strokes)
}

function addStroke(strokes, line) {
  const match = /^"([a-z0-9.-]+)"\s*=>\s*"([A-Z0-9. ]*)"$/.exec(line)
  assert.ok(match, `Expected a literal mark path in ${line}`)
  const [, name, path] = match
  assert.ok(path.trim(), `Empty mark path for ${name}`)
  assert.ok(!strokes.has(name), `Duplicate mark path for ${name}`)
  strokes.set(name, path)
}

import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"

const require = createRequire(new URL("../../../packages/db/package.json", import.meta.url))
const Original = require("better-sqlite3")

export default new Proxy(Original, {
  construct: (target, [filename, options]) => {
    if (filename !== ":memory:") return new target(filename, options)

    const folder = mkdtempSync(join(process.env.BLOOD_KIT_SCRATCH ?? tmpdir(), "blood-memory-"))
    const sqlite = new target(join(folder, "memory.sqlite"), options)
    sqlite.pragma("journal_mode = WAL")
    const close = sqlite.close.bind(sqlite)
    sqlite.close = () => {
      close()
      rmSync(folder, { recursive: true, force: true })
      return sqlite
    }
    return sqlite
  }
})

import { execFileSync } from "node:child_process"
import { existsSync, realpathSync, renameSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

const DATABASE = ".codevisor/data/codevisor-server.sqlite"
const CLONE = process.platform === "darwin" ? ["-Rc"] : ["-R", "--reflink=auto"]

export const openHome = (given) => {
  const home = resolve(given)
  const kept = `${home}.kept`
  if (!existsSync(kept)) {
    refuseRealHome(home)
    renameSync(home, kept)
  }
  const clear = () => rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  return {
    home,
    database: join(kept, DATABASE),
    changedDatabase: join(home, DATABASE),
    renew: () => {
      clear()
      execFileSync("cp", [...CLONE, kept, home])
    },
    restore: () => {
      clear()
      renameSync(kept, home)
    }
  }
}

const refuseRealHome = (home) => {
  if (!existsSync(join(home, DATABASE))) throw new Error(`${home} has no Codevisor data`)
  if (realpathSync(home) === realpathSync(homedir())) {
    throw new Error(
      "That is your own home folder. Use one made by update-rehearsal's heavy-folder.mjs"
    )
  }
}

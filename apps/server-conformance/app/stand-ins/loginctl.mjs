import { readFileSync } from "node:fs"
import { join } from "node:path"

import { root, words } from "./linux-machine.mjs"

const logins = JSON.parse(readFileSync(join(root, "logins.json"), "utf8"))

if (words[0] === "list-sessions")
  for (const { Id, Name } of logins) console.log(`  ${Id} 1000 ${Name} seat0 tty2`)
if (words[0] === "show-session") {
  const login = logins.find(({ Id }) => Id === words[1])
  for (const [name, value] of Object.entries(login)) console.log(`${name}=${value}`)
}
if (words[0] === "show-user") console.log("no")

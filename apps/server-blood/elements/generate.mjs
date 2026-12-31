import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import * as acting from "./scripts/acting.mjs"
import * as locating from "./scripts/locating.mjs"
import * as pointer from "./scripts/pointer.mjs"
import * as reading from "./scripts/reading.mjs"

const folder = fileURLToPath(new URL(".", import.meta.url))
const constantName = (name) => name.replaceAll(/([A-Z])/g, "_$1").toUpperCase()
const constant = ([name, script]) =>
  `pub const ${constantName(name)}: str = r######"${script.toString()}"######`

const constants = [locating, acting, reading, pointer].flatMap(Object.entries).map(constant)

writeFileSync(
  join(folder, "scripts.blood"),
  `namespace server.elements\n\n${constants.join("\n\n")}\n`
)

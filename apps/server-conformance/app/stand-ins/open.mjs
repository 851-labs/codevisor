import { appendFileSync } from "node:fs"
import { join } from "node:path"

appendFileSync(join(process.env.HOME, "opened.txt"), `${JSON.stringify(process.argv.slice(2))}\n`)

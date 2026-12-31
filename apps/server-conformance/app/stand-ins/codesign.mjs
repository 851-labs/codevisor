import { appendFileSync } from "node:fs"
import { join } from "node:path"

appendFileSync(join(process.env.HOME, "codesign.log"), `${JSON.stringify(process.argv.slice(2))}\n`)

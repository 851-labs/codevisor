import { join } from "node:path"

import { requireRust } from "../../devtools/src/rust.ts"

await requireRust(join(import.meta.dirname, "../../.."))

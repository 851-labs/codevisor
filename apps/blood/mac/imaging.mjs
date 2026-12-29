import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { isSea } from "node:sea"

if (!isSea()) throw new Error("Blood Imaging requires the installed reader")
const contents = dirname(dirname(process.execPath))
const path = join(contents, "Frameworks", "BloodImaging.node")
export const imaging = createRequire(process.execPath)(path)

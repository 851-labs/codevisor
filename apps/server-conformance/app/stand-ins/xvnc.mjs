import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { after, appearWithParent, note, root, share, untilTold, words } from "./linux-machine.mjs"

const number = words[0].slice(1)
const files = [join(root, "tmp/.X11-unix", `X${number}`), join(root, "tmp", `.X${number}-lock`)]

appearWithParent("Xvnc")
note("Xvnc", words)
for (const file of files) writeFileSync(file, `${process.pid}\n`)
share(after("-rfbunixpath"), process.env.STAND_IN_TCP === "1")
untilTold(() => files.forEach((file) => rmSync(file, { force: true })))

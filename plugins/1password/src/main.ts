import { serveStdio } from "@codevisor/plugin-kit"

import { createPasswordServer } from "./server.js"

await serveStdio(createPasswordServer(), process.stdin, process.stdout)

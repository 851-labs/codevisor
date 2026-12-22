import { serveStdio } from "@codevisor/plugin-kit"

import { createGitHubServer } from "./github-server.js"

await serveStdio(createGitHubServer(), process.stdin, process.stdout)

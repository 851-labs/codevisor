import { serveStdio } from "@codevisor/plugin-kit"

import { slackFetchFrom } from "./slack-api.js"
import { createSlackServer } from "./slack-server.js"

await serveStdio(
  createSlackServer({ fetch: slackFetchFrom(process.env) }),
  process.stdin,
  process.stdout
)

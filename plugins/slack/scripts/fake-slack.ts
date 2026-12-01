import { createServer } from "node:http"

import { requiredUserScopes } from "../src/slack-check.js"

const userToken = process.env.FAKE_SLACK_USER_TOKEN ?? "xoxp-1111-2222-tophat"
const port = 12680

const identity = {
  url: "https://acme-tophat.slack.com/",
  team: "Acme Tophat",
  user: "dana",
  team_id: "T0ACME00001",
  user_id: "U0DANA00001"
}

createServer((request, response) => {
  const method = request.url?.replace(/^\//, "") ?? ""
  const authorized = request.headers.authorization === `Bearer ${userToken}`
  response.setHeader("content-type", "application/json")
  if (!authorized) {
    response.end(JSON.stringify({ ok: false, error: "invalid_auth" }))
    return
  }
  response.setHeader("x-oauth-scopes", requiredUserScopes.join(","))
  if (method !== "auth.test") {
    response.end(JSON.stringify({ ok: false, error: "unknown_method" }))
    return
  }
  response.end(JSON.stringify({ ok: true, ...identity }))
}).listen(port, "127.0.0.1")

console.log(`Fake Slack Web API for ${userToken}: http://127.0.0.1:${port}`)

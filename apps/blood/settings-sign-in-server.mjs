import assert from "node:assert/strict"

import { managedServer } from "./mac/managed-fixture.mjs"
import { accountFixture } from "./settings-account-fixture.mjs"
import { reports } from "./settings-transport-fixture.mjs"

export async function signInServer(t, pi = false) {
  const f = accountFixture()
  const account = "/v1/harnesses/codex/accounts/local-account"
  const flowId = "flow-sample"
  const record = { id: flowId, accountId: f.row.id }
  const piHarness = {
    id: "pi",
    name: "Pi",
    source: "registry",
    enabled: true,
    desiredEnabled: true,
    readiness: { state: "ready", version: "1.0", path: "/synthetic/bin/pi" }
  }
  const provider = { id: "openai", name: "OpenAI", methods: ["oauth"] }
  const providers = "/v1/harnesses/pi/providers"
  const status = "/v1/harnesses/pi/auth-flows/" + flowId
  const authorization = "https://auth.openai.com/codex/device"
  const auth = {
    ...f.harness,
    auth: {
      accounts: f.rows,
      state: f.row.authState,
      loginMethods: f.methods,
      supportsMultipleAccounts: true
    }
  }
  const result = { probes: 0, finish: false, cancelled: false }
  const catalog = pi ? [piHarness] : [auth]
  const routes = {
    "GET /v1/harnesses?include=lifecycle": () => {
      auth.auth.state = f.row.authState
      return { status: 200, body: catalog }
    },
    ["POST " + account + "/login"]: (body) => {
      assert.deepEqual(body, { methodId: "chatgptDeviceCode" })
      return {
        status: 201,
        body: {
          ...record,
          kind: "deviceCode",
          verificationUrl: authorization,
          userCode: "DEMO-1234"
        }
      }
    },
    ["POST " + account + "/auth/probe"]: (body) => {
      assert.deepEqual(body, {})
      result.probes++
      if (result.finish) f.signedIn()
      else f.row.authState = "checking"
      return { status: 200, body: f.row }
    },
    ["DELETE " + account + "/login/" + flowId]: () => {
      result.cancelled = true
      f.row.authState = "unauthenticated"
      return { status: 204 }
    },
    ["POST " + providers + "/openai/login"]: (body) => {
      assert.deepEqual(body, { method: "oauth" })
      return { status: 201, body: { id: flowId, state: "running", providerId: "openai" } }
    },
    ["POST " + status + "/answer"]: (body) => {
      assert.deepEqual(body, { value: "synthetic-answer" })
      provider.credentialType = "oauth"
      return { status: 200, body: { id: flowId, state: "complete", providerId: "openai" } }
    }
  }
  const server = await managedServer(t, { routes })
  reports(server.pages)
  server.pages.set("/v1/events/cursor", {
    cursor: server.pages.get("/v1/navigation").eventCursor ?? 0
  })
  server.pages.set("/v1/harnesses/codex/bundled-app", {})
  server.pages.set("/v1/harnesses/codex/accounts", f.rows)
  server.pages.set("/v1/sync/settings", { namespace: "settings", entries: [] })
  server.pages.set(providers, [provider])
  server.pages.set(status, {
    id: flowId,
    state: "waiting",
    providerId: "openai",
    prompt: {
      id: "secret-prompt",
      type: "manual_code",
      message: "Complete authorization",
      options: []
    }
  })
  return { result, server, status, providers, account }
}

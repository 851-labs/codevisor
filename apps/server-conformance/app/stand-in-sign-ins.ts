import { createServer, type IncomingMessage, type ServerResponse } from "node:http"

import { onTestFinished } from "vitest"

import { parsed } from "./reading.js"
import { clearForTest, setForTest } from "./stand-in-server.js"

export interface SignInCall {
  readonly path: string
  readonly said: Readonly<Record<string, unknown>>
  readonly headers: IncomingMessage["headers"]
}

export interface SignInHosts {
  readonly calls: Array<SignInCall>
  readonly revoked: Set<string>
  readonly approve: () => void
  readonly goOffline: () => void
}

interface Answer {
  readonly status?: number
  readonly body: unknown
}

const HOURS_S = 3_600
const OWN_SIGN_INS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "GROK_HOME",
  "OPENAI_API_KEY",
  "PI_CODING_AGENT_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME"
]
const HOSTS = {
  "https://auth.openai.com": "/openai",
  "https://platform.claude.com": "/claude",
  "https://api.anthropic.com": "/anthropic",
  "https://auth.x.ai": "/xai"
}

export const token = (claims: Readonly<Record<string, unknown>>): string =>
  [{ alg: "none" }, claims, "signature"]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".")

export const codexToken = (name: string): string =>
  token({
    name,
    sub: "user-1",
    email: "worker@example.com",
    exp: Math.floor(Date.now() / 1_000) + HOURS_S,
    "https://api.openai.com/auth": {
      chatgpt_user_id: "user-1",
      chatgpt_account_id: "org-1",
      chatgpt_plan_type: "pro"
    }
  })

const refreshed = (name: string, access: string): Answer => ({
  body: { access_token: access, refresh_token: `${name}-refresh-2`, expires_in: HOURS_S }
})

export const openSignInHosts = async (): Promise<SignInHosts> => {
  clearForTest(OWN_SIGN_INS)
  const calls: Array<SignInCall> = []
  const revoked = new Set<string>()
  let isApproved = false
  let isOnline = true

  const messages = ({ headers }: SignInCall): Answer => {
    if (revoked.has(headers.authorization ?? "")) return { status: 401, body: { error: "expired" } }
    return { body: { heard: headers.authorization, version: headers["anthropic-version"] } }
  }
  const xaiToken = ({ said }: SignInCall): Answer => {
    if (said["grant_type"] === "refresh_token") return refreshed("xai", "xai-access-2")
    if (!isApproved) return { status: 400, body: { error: "authorization_pending" } }
    return {
      body: {
        access_token: token({ sub: "grok-1", email: "worker@example.com", name: "Worker" }),
        refresh_token: "xai-refresh-1",
        expires_in: HOURS_S
      }
    }
  }
  const routes: Readonly<Record<string, (call: SignInCall) => Answer>> = {
    "/openai/oauth/token": () => refreshed("codex", codexToken("second")),
    "/claude/v1/oauth/token": () => refreshed("claude", "claude-access-2"),
    "/anthropic/v1/messages": messages,
    "/xai/oauth2/device/code": () => ({
      body: {
        device_code: "device-1",
        user_code: "ABCD-1234",
        verification_uri: "https://accounts.x.ai/device",
        verification_uri_complete: "https://accounts.x.ai/device?user_code=ABCD-1234",
        expires_in: 60,
        interval: 0.1
      }
    }),
    "/xai/oauth2/token": xaiToken
  }

  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const call = { path: request.url ?? "", said: await bodyOf(request), headers: request.headers }
    calls.push(call)
    const route = routes[call.path]
    if (!isOnline || route === undefined) return void request.socket.destroy()
    const { status = 200, body } = route(call)
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
  }
  const server = createServer((request, response) => void answer(request, response))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => void server.close())
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("No port")

  const places = Object.entries(HOSTS).map(([origin, path]) => [
    origin,
    `http://127.0.0.1:${address.port}${path}`
  ])
  setForTest("BLOOD_SERVER_SIGN_IN_HOSTS", JSON.stringify(Object.fromEntries(places)))
  setForTest("BLOOD_SERVER_SHARES_ACCOUNTS", "1")
  return {
    calls,
    revoked,
    approve: () => void (isApproved = true),
    goOffline: () => void (isOnline = false)
  }
}

const bodyOf = async (request: IncomingMessage): Promise<Record<string, unknown>> => {
  let text = ""
  for await (const chunk of request) text += String(chunk)
  if (request.headers["content-type"]?.includes("form"))
    return Object.fromEntries(new URLSearchParams(text))
  return text === "" ? {} : parsed<Record<string, unknown>>(text)
}

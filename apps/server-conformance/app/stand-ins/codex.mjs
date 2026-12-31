import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"

const home = process.env["HOME"] ?? ""
const folder = process.env["CODEX_HOME"] ?? join(home, ".codex")
const authFile = join(folder, "auth.json")
const decision = join(home, "codex-decision")
const LOOK_MS = 20

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)

const account = () => (existsSync(authFile) ? JSON.parse(readFileSync(authFile, "utf8")) : null)

const grantFile = join(home, "codex-grant.json")
const grant = () => (existsSync(grantFile) ? JSON.parse(readFileSync(grantFile, "utf8")) : {})

const keep = (login) => {
  mkdirSync(folder, { recursive: true })
  writeFileSync(authFile, JSON.stringify({ ...login, ...grant() }))
}

const settle = (loginId) => {
  if (!existsSync(decision)) {
    setTimeout(() => settle(loginId), LOOK_MS)
    return
  }
  const success = readFileSync(decision, "utf8") === "yes"
  rmSync(decision)
  if (success) keep({ type: "chatgpt", email: "worker@example.com", planType: "pro" })
  send({ method: "account/login/completed", params: { loginId, success } })
}

const start = () => {
  settle("login-1")
  return { loginId: "login-1", authUrl: "https://auth.example/codex" }
}

const methods = {
  initialize: () => ({}),
  "account/read": () => ({ account: account(), requiresOpenaiAuth: true }),
  "account/login/start": start,
  "account/login/cancel": () => ({}),
  "account/logout": () => {
    rmSync(authFile, { force: true })
    return {}
  }
}

const hear = (line) => {
  const { id, method } = JSON.parse(line)
  if (id === undefined) return
  const answer = methods[method]
  if (answer === undefined) send({ id, error: { code: -32601, message: `No ${method}` } })
  else send({ id, result: answer() })
}

const saveKey = () => {
  if (readFileSync(0, "utf8").trim() !== "sk-test") throw new Error("That key is wrong")
  keep({ type: "apiKey" })
}

if (process.argv.includes("--version")) console.log("codex-cli 99.0.0")
else if (process.argv.includes("--with-api-key")) saveKey()
else
  createInterface({ input: process.stdin })
    .on("line", hear)
    .on("close", () => process.exit(0))

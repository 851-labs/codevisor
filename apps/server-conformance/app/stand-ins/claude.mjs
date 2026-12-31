import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"

const folder = process.env["CLAUDE_CONFIG_DIR"] ?? join(process.env["HOME"] ?? "", ".claude")
const authFile = join(folder, "stand-in-login.json")
const words = process.argv.slice(2).join(" ")

const status = () =>
  existsSync(authFile) ? JSON.parse(readFileSync(authFile, "utf8")) : { loggedIn: false }

const signIn = ({ authorizationCode, state }) => {
  if (authorizationCode !== "good" || state !== "s1") throw new Error("Invalid code")
  mkdirSync(folder, { recursive: true })
  const login = {
    loggedIn: true,
    authMethod: "claude.ai",
    email: "worker@example.com",
    orgId: "org-1"
  }
  writeFileSync(authFile, JSON.stringify(login))
  keepGrant()
  return {}
}

const grantFile = join(process.env["HOME"] ?? "", "claude-grant.json")
const keepGrant = () => {
  if (!existsSync(grantFile)) return
  const { credentials, settings } = JSON.parse(readFileSync(grantFile, "utf8"))
  writeFileSync(join(folder, ".credentials.json"), JSON.stringify(credentials))
  writeFileSync(join(folder, ".claude.json"), JSON.stringify(settings))
}

const requests = {
  initialize: () => ({}),
  claude_authenticate: () => ({
    manualUrl: "https://claude.example/sign-in",
    automaticUrl: "https://claude.example/auto"
  }),
  claude_oauth_callback: signIn
}

const reply = (request_id, outcome) =>
  process.stdout.write(
    `${JSON.stringify({ type: "control_response", response: { request_id, ...outcome } })}\n`
  )

const hear = (line) => {
  const { type, request_id, request } = JSON.parse(line)
  if (type !== "control_request") return
  try {
    reply(request_id, { subtype: "success", response: requests[request.subtype](request) })
  } catch (cause) {
    reply(request_id, { subtype: "error", error: cause.message })
  }
}

const say = (code) => {
  console.log(JSON.stringify(status()))
  process.exit(code)
}

const versionFile = join(process.env["HOME"] ?? "", "claude-version")
const gate = join(process.env["HOME"] ?? "", "claude-may-update")

const update = () => {
  if (!existsSync(gate)) {
    setTimeout(update, 20)
    return
  }
  const decision = readFileSync(gate, "utf8")
  rmSync(gate)
  if (decision !== "yes") throw new Error("The download failed")
  writeFileSync(versionFile, "99.1.0")
  console.log("Updated Claude Code")
}

if (words === "--version")
  console.log(
    `${existsSync(versionFile) ? readFileSync(versionFile, "utf8") : "99.0.0"} (Claude Code)`
  )
else if (words === "update") update()
else if (words === "auth status --json") say(status().loggedIn ? 0 : 1)
else if (words === "auth logout") rmSync(authFile, { force: true })
else
  createInterface({ input: process.stdin })
    .on("line", hear)
    .on("close", () => process.exit(0))

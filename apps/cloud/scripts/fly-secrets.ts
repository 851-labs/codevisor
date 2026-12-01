import { spawnSync } from "node:child_process"

const required = ["CLOUD_DATABASE_URL", "BETTER_AUTH_SECRET", "REALTIME_SIGNING_KEY"]

const optional = [
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "APPLE_CLIENT_ID",
  "APPLE_TEAM_ID",
  "APPLE_KEY_ID",
  "APPLE_PRIVATE_KEY",
  "RESEND_API_KEY",
  "AUTH_EMAIL_FROM",
  "PLUGIN_REPORT_SLACK_WEBHOOK",
  "MCP_GITHUB_CLIENT_ID",
  "MCP_GITHUB_CLIENT_SECRET",
  "MCP_SLACK_CLIENT_ID",
  "MCP_SLACK_CLIENT_SECRET",
  "MANAGED_OAUTH_CLOUD_CALLBACK"
]

const app = process.argv[2] ?? "codevisor-cloud"
const present = (name: string): boolean => (process.env[name] ?? "") !== ""

const missing = required.filter((name) => !present(name))
if (missing.length > 0) {
  console.error(`::error::Actions secrets missing for the Fly cloud: ${missing.join(", ")}`)
  process.exit(1)
}

const names = [...required, ...optional.filter(present)]
const payload = names.map((name) => `${name}="""${process.env[name]}"""`).join("\n")
const result = spawnSync("flyctl", ["secrets", "import", "--stage", "--app", app], {
  input: payload,
  stdio: ["pipe", "inherit", "inherit"]
})
if (result.status !== 0) process.exit(result.status ?? 1)
console.log(`Staged ${names.length} secrets for ${app}: ${names.join(", ")}`)

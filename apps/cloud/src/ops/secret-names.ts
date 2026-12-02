export const CLOUD_SECRET_NAMES = [
  "BETTER_AUTH_SECRET",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "APPLE_CLIENT_ID",
  "APPLE_TEAM_ID",
  "APPLE_KEY_ID",
  "APPLE_PRIVATE_KEY",
  "RESEND_API_KEY",
  "AUTH_EMAIL_FROM",
  "MCP_GITHUB_CLIENT_ID",
  "MCP_GITHUB_CLIENT_SECRET",
  "MCP_SLACK_CLIENT_ID",
  "MCP_SLACK_CLIENT_SECRET",
  "MANAGED_OAUTH_CLOUD_CALLBACK",
  "PLUGIN_REPORT_SLACK_WEBHOOK",
  "REALTIME_SIGNING_KEY"
] as const

export type CloudSecretName = (typeof CLOUD_SECRET_NAMES)[number]

export const REQUIRED_CLOUD_SECRETS: ReadonlyArray<CloudSecretName> = [
  "BETTER_AUTH_SECRET",
  "REALTIME_SIGNING_KEY"
]

export interface CloudSecrets {
  readonly values: Partial<Record<CloudSecretName, string>>
  readonly missing: ReadonlyArray<CloudSecretName>
}

export const presentSecrets = (source: object): CloudSecrets => {
  const values: Partial<Record<CloudSecretName, string>> = {}
  const missing: CloudSecretName[] = []
  for (const name of CLOUD_SECRET_NAMES) {
    const value: unknown = Reflect.get(source, name)
    if (typeof value === "string" && value !== "") values[name] = value
    else missing.push(name)
  }
  return { values, missing }
}

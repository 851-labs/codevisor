export interface HostedMcpConfig {
  readonly host: string
  readonly port: number
  readonly publicBaseUrl: string
  readonly cloudUrl: string
  readonly realtimeUrl: string
  readonly dataDir: string
  readonly skillsDir?: string
  readonly fly?: { readonly app: string; readonly machineId: string }
}

const required = (env: NodeJS.ProcessEnv, name: string): string => {
  const value = env[name]?.trim()
  if (value === undefined || value === "") throw new Error(`${name} is required`)
  return value.replace(/\/+$/, "")
}

export const hostedMcpConfig = (env: NodeJS.ProcessEnv): HostedMcpConfig => {
  const publicBaseUrl = required(env, "PUBLIC_BASE_URL")
  const flyApp = env["FLY_APP_NAME"]
  const flyMachine = env["FLY_MACHINE_ID"]
  return {
    host: env["HOST"] ?? "0.0.0.0",
    port: Number(env["PORT"] ?? "8080"),
    publicBaseUrl,
    cloudUrl: env["CLOUD_URL"]?.replace(/\/+$/, "") || publicBaseUrl,
    realtimeUrl: env["REALTIME_URL"]?.replace(/\/+$/, "") || publicBaseUrl,
    dataDir: env["DATA_DIR"] ?? "/tmp/codevisor-hosted-mcp",
    ...(env["SKILLS_DIR"] ? { skillsDir: env["SKILLS_DIR"] } : {}),
    ...(flyApp && flyMachine ? { fly: { app: flyApp, machineId: flyMachine } } : {})
  }
}

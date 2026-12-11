export const SKILLS_NAMESPACE = "codevisor-skills"
export const SHARED_ACCOUNTS_NAMESPACE = "harness-shared-accounts"

export const MACHINE_ENVIRONMENT_NAMESPACES = [
  "settings",
  SKILLS_NAMESPACE,
  "mcps",
  "harness-accounts",
  "harnesses",
  "mcp-readiness",
  "mcp-overlays",
  "harness-credentials",
  SHARED_ACCOUNTS_NAMESPACE,
  "harness-readiness",
  "client-preferences",
  "feature-flags",
  "plugin-accounts",
  "bot-sections",
  "workspace-sections",
  "voice"
] as const
export type MachineEnvironmentNamespace = (typeof MACHINE_ENVIRONMENT_NAMESPACES)[number]

export const CLOUD_SANDBOX_NAMESPACES = [
  "sandbox-accounts",
  "sandbox-profiles",
  "sandbox-records"
] as const

export const isMachineEnvironmentNamespace = (
  namespace: string
): namespace is MachineEnvironmentNamespace =>
  (MACHINE_ENVIRONMENT_NAMESPACES as ReadonlyArray<string>).includes(namespace)

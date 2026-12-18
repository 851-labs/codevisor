import { Schema } from "effect"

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

export const SANDBOX_ENVIRONMENT_APPLY_PATHS = [
  "/v1/sync/mcps/reconcile",
  "/v1/sync/harnesses/reconcile",
  "/v1/sync/credentials/reconcile",
  "/v1/sync/accounts/publish"
] as const

export const CLOUD_SANDBOX_NAMESPACES = [
  "sandbox-accounts",
  "sandbox-profiles",
  "sandbox-records"
] as const

export const isMachineEnvironmentNamespace = (
  namespace: string
): namespace is MachineEnvironmentNamespace =>
  (MACHINE_ENVIRONMENT_NAMESPACES as ReadonlyArray<string>).includes(namespace)

export const UploadedProject = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  repoUrl: Schema.optional(Schema.String)
})
export type UploadedProject = typeof UploadedProject.Type

export const UploadProjectsRequest = Schema.Struct({ projects: Schema.Array(UploadedProject) })
export type UploadProjectsRequest = typeof UploadProjectsRequest.Type

export const AccountProject = Schema.Struct({
  ...UploadedProject.fields,
  repoKey: Schema.optional(Schema.String),
  machineId: Schema.String
})
export type AccountProject = typeof AccountProject.Type

export const AccountProjectsResponse = Schema.Struct({ projects: Schema.Array(AccountProject) })
export type AccountProjectsResponse = typeof AccountProjectsResponse.Type

export const AccountSkill = Schema.Struct({ name: Schema.String, hash: Schema.String })
export type AccountSkill = typeof AccountSkill.Type
export const AccountSkillsResponse = Schema.Struct({ skills: Schema.Array(AccountSkill) })
export type AccountSkillsResponse = typeof AccountSkillsResponse.Type

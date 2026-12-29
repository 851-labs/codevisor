import {
  SHARED_ACCOUNTS_NAMESPACE,
  repoIdentityKey,
  type GitSignIn,
  type UploadedProject
} from "@codevisor/api"
import {
  selectedSharedAccount,
  sharedAccounts,
  sharedApiKey,
  sharedOAuthIdentity,
  type SharedHarnessAccount
} from "@codevisor/harness-manager/sign-ins"
import {
  latestSyncTimestamp,
  nextSyncTimestamp,
  type SyncEntryRecord
} from "@codevisor/sync/entries"
import { z } from "zod"

import catalog from "../generated/plugin-catalog.json"
import type { MachineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import { CLOUD_CREATOR } from "./manager.js"
import { runnerHarness, runnerNames, type RunnerHarness } from "./runner-setup.js"
import type { CredentialReference, SignInBundle } from "./tokens.js"

const displayName = z.string().trim().min(1).max(256)
const secret = z.string().regex(/^[!-~]+$/)
const signInRequest = z.union([
  z.strictObject({ apiKey: secret, label: displayName.optional() }),
  z.strictObject({
    accessToken: secret,
    subject: displayName,
    expiresAt: z.int().positive(),
    refreshToken: secret.optional(),
    organizationId: displayName.optional(),
    email: displayName.optional(),
    planType: displayName.optional(),
    idToken: secret.optional(),
    label: displayName.optional()
  })
])

interface SignIn {
  readonly harnessId: RunnerHarness
  readonly bundle: SignInBundle
  readonly label: string | undefined
}

export const clientSignIn = (harness: string, raw: unknown, now: number): SignIn => {
  const parsed = signInRequest.safeParse(raw)
  const selected = runnerHarness.safeParse(harness)
  if (!parsed.success || !selected.success)
    throw new SandboxFailure(400, "Provide a Codex or Claude Code sign-in")

  const harnessId = selected.data
  const { label, ...input } = parsed.data
  if ("apiKey" in input) {
    return { harnessId, bundle: sharedApiKey(harnessId, input.apiKey), label }
  }

  if (input.subject.startsWith("key:")) throw new SandboxFailure(400, "Provide an OAuth account ID")
  if (harnessId === "codex" && !input.organizationId)
    throw new SandboxFailure(400, "Provide the Codex account ID")
  if (input.expiresAt <= now && !input.refreshToken)
    throw new SandboxFailure(400, "This sign-in has expired")

  const bundle: SignInBundle = {
    harnessId,
    subject: input.subject,
    accessToken: input.accessToken,
    expiresAt: input.expiresAt,
    ownership: "managed",
    ...(input.organizationId && { organizationId: input.organizationId }),
    ...(input.refreshToken && { refreshToken: input.refreshToken }),
    ...(input.email && { email: input.email }),
    ...(input.planType && { planType: input.planType }),
    ...(input.idToken && { idToken: input.idToken })
  }
  return { harnessId, bundle, label }
}

export const saveSignIn = async (
  environment: MachineEnvironment,
  signIn: SignIn,
  storeCredential: (previous?: CredentialReference) => Promise<CredentialReference>,
  now: number
) => {
  const { harnessId, bundle } = signIn
  const id = sharedOAuthIdentity(bundle)
  const accounts = await environment.entries(SHARED_ACCOUNTS_NAMESPACE)
  const previous = sharedAccounts(accounts).find((account) => account.id === id)
  const existing = previous?.credential
  const credential = await storeCredential(existing && "key" in existing ? existing : undefined)
  const label = signIn.label ?? previous?.label ?? bundle.email ?? runnerNames[harnessId]
  const value: SharedHarnessAccount = {
    id,
    harnessId,
    label,
    subject: bundle.subject,
    ...(bundle.email && { email: bundle.email }),
    ...(bundle.organizationId && { organizationId: bundle.organizationId }),
    createdAt: previous?.createdAt ?? now,
    credential
  }

  const timestamp = cloudTimestamp(accounts, now)
  await environment.merge(SHARED_ACCOUNTS_NAMESPACE, [
    { key: id, value, timestamp },
    { key: "selected:" + harnessId, value: { id, automatic: false }, timestamp }
  ])
  await enableHarness(environment, harnessId, now)
  return { id, harnessId, label }
}

export const setupSummary = async (environment: MachineEnvironment) => {
  const [accounts, servers] = await Promise.all([
    environment.entries(SHARED_ACCOUNTS_NAMESPACE),
    environment.entries("mcps")
  ])
  const selections = new Set(
    runnerHarness.options.map((id) => selectedSharedAccount(accounts, id)?.id)
  )
  const signIns = sharedAccounts(accounts).flatMap(({ id, harnessId, label, credential }) => {
    if (!credential || !("key" in credential) || !runnerHarness.safeParse(harnessId).success)
      return []
    const selected = selections.has(id)
    return [{ id, harnessId, label, selected }]
  })
  const plugins = servers.flatMap(({ key, value, deleted }) => {
    if (deleted) return []
    const plugin = pluginSummary.safeParse(value)
    if (!plugin.success || plugin.data.name !== key) return []
    return [plugin.data]
  })
  return { signIns, plugins }
}

const pluginSummary = z.object({ name: displayName, enabled: z.boolean() })
export const https = z.url({ protocol: /^https$/, hostname: z.regexes.domain }).pipe(
  z.string().refine((value) => {
    const url = new URL(value)
    return !url.username && !url.password && !url.hash
  })
)

const bundled = new Map(
  catalog.firstParty
    .filter((entry) => entry._meta?.["dev.codevisor/plugin"]?.bundled)
    .map((entry) => [entry.name, entry.version])
)

export const bundledPlugin = (name: string, catalogId: string, enabled: boolean) => {
  const catalogVersion = bundled.get(catalogId)
  if (!catalogVersion) return undefined
  return {
    name,
    catalogId,
    catalogVersion,
    enabled,
    transport: "stdio",
    command: "codevisor-plugin",
    args: [catalogId],
    authType: "none"
  }
}

const remotePlugin = z.strictObject({
  url: https,
  enabled: z.boolean().default(true),
  catalogId: displayName.refine((id) => !bundled.has(id)).optional(),
  bearerToken: secret.optional(),
  headers: z.record(z.string(), z.string()).optional()
})

const pluginRequest = z.union([
  remotePlugin,
  z.strictObject({ catalogId: z.string(), enabled: z.boolean().default(true) })
])

const pluginValue = (key: string, input: z.infer<typeof pluginRequest>) => {
  if (!("url" in input)) {
    const plugin = bundledPlugin(key, input.catalogId, input.enabled)
    if (!plugin) throw new SandboxFailure(400, "Choose a bundled plugin from the catalog")
    return plugin
  }
  validateHeaders(input.headers, input.bearerToken)
  const authType = input.bearerToken ? "bearer" : "none"
  return { ...input, name: key, transport: "http", args: [], authType }
}

export const savePlugin = async (
  environment: MachineEnvironment,
  key: string,
  raw: unknown,
  now: number
) => {
  const parsed = pluginRequest.safeParse(raw)
  if (!parsed.success || !displayName.safeParse(key).success || key.trim() !== key)
    throw new SandboxFailure(400, "Provide a plugin name and a bundled catalog ID or HTTPS MCP URL")

  const value = pluginValue(key, parsed.data)
  const timestamp = cloudTimestamp(await environment.entries("mcps"), now)
  await environment.merge("mcps", [{ key, value, timestamp }])
  return { name: key, enabled: value.enabled }
}

export const clientGitSignIns = (signIns: readonly GitSignIn[]) => {
  if (signIns.length > 1) throw new SandboxFailure(400, "Provide one GitHub sign-in")
  return signIns.map(({ host, token }) => {
    if (host.toLowerCase() !== "github.com" || !secret.safeParse(token).success)
      throw new SandboxFailure(400, "Provide a GitHub sign-in")
    return { host: "github.com", token }
  })
}

export const validateClientProjects = (projects: readonly UploadedProject[]) => {
  const ids = new Set<string>()
  for (const { id, name, repoUrl } of projects) {
    if (!id.trim() || !name.trim() || ids.has(id.toLowerCase()))
      throw new SandboxFailure(400, "Provide a name and a unique ID for each project")
    ids.add(id.toLowerCase())
    if (repoUrl !== undefined && !validRepository(repoUrl))
      throw new SandboxFailure(400, "Provide an HTTPS repository URL without credentials")
  }
}

const validRepository = (url: string): boolean => {
  if (!https.safeParse(url).success || url.includes("?")) return false
  try {
    return repoIdentityKey(url) !== undefined
  } catch {
    return false
  }
}

const validateHeaders = (headers: Record<string, string> | undefined, bearerToken?: string) => {
  if (!headers) return
  try {
    const parsed = new Headers(headers)
    if (bearerToken && parsed.has("authorization")) throw new Error("Duplicate authorization")
  } catch {
    throw new SandboxFailure(400, "Invalid plugin headers")
  }
}

const cloudTimestamp = (entries: readonly SyncEntryRecord[], now: number) =>
  nextSyncTimestamp(CLOUD_CREATOR, latestSyncTimestamp(entries), now)

const enableHarness = async (environment: MachineEnvironment, key: RunnerHarness, now: number) => {
  const entries = await environment.entries("harnesses")
  const previous = entries.find((entry) => !entry.deleted && entry.key === key)?.value
  const fields = typeof previous === "object" && previous !== null ? previous : {}
  const value = { ...fields, enabled: true, installed: true, uninstall: false }
  await environment.merge("harnesses", [{ key, value, timestamp: cloudTimestamp(entries, now) }])
}

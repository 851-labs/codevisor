import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import type { AgentRuntimeService, HarnessAccountContext } from "@codevisor/agent-runtime"
import {
  type Harness,
  type HealthResponse,
  type Project,
  repoIdentityKey,
  type ServerInfo
} from "@codevisor/api"
import { HttpFailure, stringField } from "@codevisor/machine-routes"
import { Effect, Schema } from "effect"

import type { agentGateway } from "./agent-gateway.js"
import { archiveBranch, rememberBranch } from "./branch-sync.js"
import type { ChatBinding } from "./chat-bindings.js"
import type { UploadClientOptions } from "./chat-upload-client.js"
import { ManagedHarnessId, type ManagedProject } from "./standalone-config.js"

export const ManagedToken = Schema.Struct({
  harnessId: ManagedHarnessId,
  accessToken: Schema.NonEmptyString,
  organizationId: Schema.optionalKey(Schema.NonEmptyString),
  planType: Schema.optionalKey(Schema.NonEmptyString),
  authMethod: Schema.optionalKey(Schema.Literal("apiKey"))
})
const decodeToken = Schema.decodeUnknownOption(ManagedToken)
const isManagedHarness = Schema.is(ManagedHarnessId)

export const runnerVersion = async (dataDir: string) =>
  (await readFile(join(dataDir, "../runner/VERSION"), "utf8")).trim()

export const managedProject = (
  project: ManagedProject,
  runtime: AgentRuntimeService,
  cloud: UploadClientOptions,
  dataDir: string,
  { deviceId, name: deviceName }: { deviceId: string; name: string }
) => {
  const { id, name, createdAt, folderPath, repoUrl, harnessId = "codex" } = project
  const token = async (rejected?: string) => {
    const url =
      cloud.api() +
      "/api/machine/sandbox-credentials/" +
      encodeURIComponent(project.credentialId) +
      "/token"
    const response = await (cloud.fetch ?? fetch)(url, {
      method: "POST",
      headers: { "x-api-key": cloud.apiKey, "content-type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ rejected })
    })
    const harness = harnessId === "codex" ? "Codex" : "Claude Code"
    if (!response.ok)
      throw new HttpFailure(response.status, `Reconnect ${harness} to use this sandbox`)
    const result = decodeToken(await response.json().catch(() => undefined))
    if (result._tag === "None" || result.value.harnessId !== harnessId)
      throw new HttpFailure(502, `Cloud didn't return a valid ${harness} sign-in`)
    return result.value
  }

  const account = async (binding?: ChatBinding): Promise<HarnessAccountContext> => {
    const wrongBinding = binding && (binding.harnessId !== harnessId || binding.cwd !== folderPath)
    if (wrongBinding || harnessId !== "codex")
      throw new HttpFailure(403, "That chat doesn't belong to this sandbox")
    return codexAccount(join(dataDir, "codex"), project.accountId, token)
  }

  const primaryClaude =
    harnessId === "claude-code" ? { accountId: project.accountId, token } : undefined
  const validateOpen = (body: unknown) => {
    const { session, project: target } = Object(body)
    const sameProject = stringField(session, "projectId")?.toLowerCase() === id.toLowerCase()
    const wrongFolder = target && stringField(target, "folderPath") !== folderPath
    if (!isManagedHarness(stringField(session, "harnessId")) || !sameProject || wrongFolder)
      throw new HttpFailure(400, "Choose the project and an available chat on this sandbox")
  }
  const record: Project = {
    id,
    name,
    createdAt,
    origin: "codevisor",
    repoUrl,
    repoKey: repoUrl ? repoIdentityKey(repoUrl) : undefined,
    locations: [
      { id, projectId: id, folderPath, serverId: deviceId, createdAt, isGitRepository: true }
    ]
  }
  const discover = async (
    url: URL,
    inspectClaude?: Awaited<ReturnType<typeof agentGateway>>["inspectClaude"]
  ) => {
    if (url.pathname === "/v1/projects") return [record]
    if (url.pathname === "/v1/info" || url.pathname === "/v1/health") {
      const version = await runnerVersion(dataDir)
      if (url.pathname === "/v1/health")
        return { ok: true, version, database: "ready" } satisfies HealthResponse
      return {
        id: deviceId,
        cloudDeviceId: deviceId,
        name: deviceName,
        kind: "remote",
        version,
        platform: process.platform,
        bindHost: "127.0.0.1",
        features: [
          "canonical-chat-v1",
          "session-event-stream-v1",
          "transcript-pagination-v1",
          "transcript-details-v1"
        ]
      } satisfies ServerInfo & { cloudDeviceId: string }
    }
    if (url.pathname !== "/v1/harnesses" && url.pathname !== "/v1/capabilities") return undefined
    const requested = url.searchParams.get("harnessId") || harnessId
    const unavailable = url.pathname === "/v1/harnesses" ? [] : { harnesses: [] }
    if (requested === "claude-code") {
      const cwd = url.searchParams.get("cwd") || folderPath
      const result = await inspectClaude?.(
        cwd,
        url.searchParams.get("sessionId"),
        (context) => discoverHarness(url, requested, cwd, context),
        primaryClaude
      )
      return result ?? unavailable
    }
    if (requested !== harnessId) return unavailable
    return discoverHarness(url, requested, folderPath, await account())
  }
  const discoverHarness = async (
    url: URL,
    requested: string,
    cwd: string,
    context: HarnessAccountContext
  ) => {
    const available = (await Effect.runPromise(runtime.discoverHarnesses)).find(
      (h) => h.id === requested
    )
    const harness = available && authenticatedHarness(available, context)
    if (url.pathname === "/v1/harnesses") return harness ? [harness] : []
    if (harness?.readiness.state !== "ready") return { harnesses: [] }
    const selections = Object.fromEntries(
      [...url.searchParams].flatMap(([key, value]) =>
        key.startsWith("config.") && key.length > 7 ? [[key.slice(7), value]] : []
      )
    )
    const metadata = await Effect.runPromise(
      runtime.inspectHarness(harness.id, cwd, context, selections)
    )
    return {
      harnesses: [
        {
          harness,
          configOptions: metadata.configOptions,
          modes: metadata.modes,
          skills: metadata.skills,
          supportsGoals: metadata.supportsGoals,
          steersAtNextStep: metadata.steersAtNextStep,
          unappliedConfigSelections: metadata.unappliedConfigSelections,
          supportsSteering: metadata.supportsSteering ?? runtime.steer !== undefined
        }
      ]
    }
  }
  const prepareArchive = async () => {
    const branch = await archiveBranch(project.folderPath, !!project.repoUrl)
    if (branch) await rememberBranch(project, cloud, branch)
  }
  return {
    account,
    project: record,
    sandboxId: project.sandboxId,
    prepareArchive,
    discover,
    validateOpen
  }
}

export type ProjectRoutes = Pick<
  ReturnType<typeof managedProject>,
  "discover" | "validateOpen" | "project" | "sandboxId" | "prepareArchive"
>
export const codexAccount = async (
  path: string,
  accountId: string,
  token: (rejected?: string) => Promise<typeof ManagedToken.Type>
): Promise<HarnessAccountContext> => {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const initial = await token()
  const profile = { id: accountId, profileKind: "managed" as const }
  if (initial.authMethod === "apiKey")
    return { ...profile, env: { CODEX_HOME: path, OPENAI_API_KEY: initial.accessToken } }

  const initialOAuth = codexOAuth(initial)
  let first = true
  return {
    ...profile,
    env: { CODEX_HOME: path },
    oauth: {
      token: async (rejected) => {
        const useInitial = first && rejected === undefined
        first = false
        if (useInitial) return initialOAuth
        return codexOAuth(await token(rejected))
      }
    }
  }
}

const codexOAuth = (current: typeof ManagedToken.Type) => {
  if (!current.organizationId) throw new HttpFailure(409, "Reconnect Codex to use this sandbox")
  return {
    accessToken: current.accessToken,
    accountId: current.organizationId,
    ...(current.planType ? { planType: current.planType } : {})
  }
}

const authenticatedHarness = (harness: Harness, account: HarnessAccountContext): Harness => {
  const apiKey = Boolean(account.env?.OPENAI_API_KEY || account.env?.ANTHROPIC_API_KEY)
  return {
    ...harness,
    enabled: true,
    desiredEnabled: true,
    auth: {
      state: "authenticated",
      activeAccountId: account.id,
      accounts: [
        {
          id: account.id,
          harnessId: harness.id,
          profileKind: account.profileKind,
          label: apiKey ? "API key" : "Codevisor Cloud",
          ...(apiKey && { authMethod: "apiKey" }),
          authState: "authenticated",
          isActive: true,
          canLogin: false,
          canLogout: false
        }
      ],
      loginMethods: [],
      supportsMultipleAccounts: false
    }
  }
}

import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import type { AgentRuntimeService, HarnessAccountContext } from "@codevisor/agent-runtime"
import { type HealthResponse, type Project, repoIdentityKey, type ServerInfo } from "@codevisor/api"
import { HttpFailure, stringField } from "@codevisor/machine-routes"
import { Effect, Schema } from "effect"

import type { agentGateway } from "./agent-gateway.js"
import { archiveBranch, rememberBranch } from "./branch-sync.js"
import type { ChatBinding } from "./chat-bindings.js"
import type { UploadClientOptions } from "./chat-upload-client.js"
import type { ManagedProject } from "./standalone-config.js"

const decodeToken = Schema.decodeUnknownSync(
  Schema.Struct({
    harnessId: Schema.Literal("codex"),
    accessToken: Schema.NonEmptyString,
    organizationId: Schema.optionalKey(Schema.NonEmptyString),
    planType: Schema.optionalKey(Schema.NonEmptyString),
    authMethod: Schema.optionalKey(Schema.String)
  })
)

export const managedProject = (
  project: ManagedProject,
  runtime: AgentRuntimeService,
  cloud: UploadClientOptions,
  dataDir: string,
  { deviceId, name: deviceName }: { deviceId: string; name: string }
) => {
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
    if (!response.ok) throw new HttpFailure(response.status, "Reconnect Codex to use this sandbox")
    return decodeToken(await response.json())
  }

  const account = async (binding?: ChatBinding): Promise<HarnessAccountContext> => {
    if (binding && (binding.harnessId !== "codex" || binding.cwd !== project.folderPath))
      throw new Error("That chat doesn't belong to this sandbox")
    return codexAccount(join(dataDir, "codex"), project.accountId, token)
  }

  const { id, name, createdAt, folderPath, repoUrl } = project
  const validateOpen = (body: unknown) => {
    const { session, project: target } = Object(body)
    if (
      !["codex", "claude-code"].includes(stringField(session, "harnessId") ?? "") ||
      stringField(session, "projectId")?.toLowerCase() !== id.toLowerCase() ||
      (target &&
        stringField(session, "harnessId") === "codex" &&
        stringField(target, "folderPath") !== folderPath)
    )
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
      const version = (await readFile(join(dataDir, "../runner/VERSION"), "utf8")).trim()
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
    const requested = url.searchParams.get("harnessId")
    if (requested === "claude-code") {
      const cwd = url.searchParams.get("cwd") ?? folderPath
      const result = await inspectClaude?.(cwd, url.searchParams.get("sessionId"), (context) =>
        discoverHarness(url, requested, cwd, async () => context)
      )
      return result ?? (url.pathname === "/v1/harnesses" ? [] : { harnesses: [] })
    }
    return discoverHarness(url, requested || "codex", folderPath, account)
  }
  const discoverHarness = async (
    url: URL,
    requested: string,
    cwd: string,
    signIn: () => Promise<HarnessAccountContext>
  ) => {
    const list = (await Effect.runPromise(runtime.discoverHarnesses)).filter(
      (h) => h.id === requested && (h.id === "codex" || h.id === "claude-code")
    )
    if (url.pathname === "/v1/harnesses") return list
    const harness = list[0]
    if (!harness || harness.readiness.state !== "ready") return { harnesses: [] }
    const selections = Object.fromEntries(
      [...url.searchParams].flatMap(([key, value]) =>
        key.startsWith("config.") && key.length > 7 ? [[key.slice(7), value]] : []
      )
    )
    const metadata = await Effect.runPromise(
      runtime.inspectHarness(harness.id, cwd, await signIn(), selections)
    )
    return {
      harnesses: [
        {
          harness,
          configOptions: metadata.configOptions,
          modes: metadata.modes,
          skills: metadata.skills,
          supportsGoals: metadata.supportsGoals,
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
  token: (rejected?: string) => Promise<ReturnType<typeof decodeToken>>
): Promise<HarnessAccountContext> => {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const initial = await token()
  const profile = { id: accountId, profileKind: "managed" as const }
  if (initial.authMethod === "apiKey")
    return { ...profile, env: { CODEX_HOME: path, OPENAI_API_KEY: initial.accessToken } }
  let first = true
  return {
    ...profile,
    env: { CODEX_HOME: path },
    oauth: {
      token: async (rejected) => {
        const useInitial = first && rejected === undefined
        first = false
        let current = initial
        if (!useInitial) current = await token(rejected)
        if (!current.organizationId) throw new Error("Reconnect Codex to use this sandbox")
        return {
          accessToken: current.accessToken,
          accountId: current.organizationId,
          ...(current.planType ? { planType: current.planType } : {})
        }
      }
    }
  }
}

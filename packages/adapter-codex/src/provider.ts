import {
  adapterPromise,
  adapterSession,
  listCodexAgentSessions,
  preferHarnessSessionTitles,
  type AgentProvider,
  type AgentRuntimeError,
  type AgentSessionSummary,
  withoutEnv,
  type CreatedAgentSession,
  type HarnessAccountContext,
  type HarnessDefinition,
  type HarnessSessionTitle,
  type InspectionSteps,
  type LoadedAgentSession,
  type ProviderEnvironment,
  type ToolGatewayConfig,
  untrackedSteps
} from "@codevisor/agent-runtime"
import { isoTimestamp } from "@codevisor/api"
import { Effect } from "effect"

import {
  spawnCodexClient,
  type CodexClient,
  type CodexConnector,
  type CodexSpawnRequest
} from "./client.js"
import { defaultConfigFileReader } from "./config-file.js"
import { isRecord } from "./internal.js"
import { configOptionsFor, modesFor } from "./models.js"
import { handleFor } from "./session-handle.js"
import { codexThreadTitle } from "./session-title.js"
import { connectSharedCodexAccount } from "./shared-oauth.js"
import { codexSessionSkills } from "./skills.js"
import { makeStartSession } from "./start-session.js"
import { codexUsageLimitsFrom } from "./usage.js"
import { isCodexVersionNewer, readCodexVersion } from "./version.js"

export interface CodexProviderConfig {
  readonly connector?: CodexConnector
  readonly acquire?: (
    request: CodexSpawnRequest,
    account: HarnessAccountContext | undefined,
    open: (oauth?: HarnessAccountContext["oauth"]) => Promise<CodexClient>
  ) => Promise<CodexClient>
  readonly scanAgentSessions?: (limit?: number) => Promise<ReadonlyArray<AgentSessionSummary>>
  readonly versionReader?: (command: string, env: NodeJS.ProcessEnv) => string | undefined
  readonly configFileReader?: (path: string) => string | undefined
}

const codexCandidates = (definition: HarnessDefinition): ReadonlyArray<string> => [
  ...definition.detectBinaries,
  ...(definition.fallbackPaths ?? [])
]

export const makeCodexProvider = (
  environment: ProviderEnvironment,
  config: CodexProviderConfig = {}
): AgentProvider => {
  const connector = config.connector ?? spawnCodexClient
  const scanAgentSessions =
    config.scanAgentSessions ??
    ((limit) => listCodexAgentSessions(limit === undefined ? {} : { limit }))
  const versionReader = config.versionReader ?? readCodexVersion
  const readConfigFile = config.configFileReader ?? defaultConfigFileReader

  const locateCodex = (definition: HarnessDefinition): string => {
    const locatedCandidates: Array<{ command: string; version: string | undefined }> = []
    const seen = new Set<string>()
    for (const candidate of codexCandidates(definition)) {
      const located = environment.locateExecutable(candidate, environment.env)
      if (located !== undefined) {
        if (!seen.has(located)) {
          seen.add(located)
          locatedCandidates.push({
            command: located,
            version: versionReader(located, environment.env)
          })
        }
      }
    }
    let selected = locatedCandidates[0]
    for (const candidate of locatedCandidates.slice(1)) {
      if (
        selected?.version !== undefined &&
        candidate.version !== undefined &&
        isCodexVersionNewer(candidate.version, selected.version)
      ) {
        selected = candidate
      }
    }
    if (selected !== undefined) return selected.command

    const binary = definition.detectBinaries[0] ?? "codex"
    throw new Error(`${binary} not found on PATH or in the Codex app`)
  }

  const connect = async (
    definition: HarnessDefinition,
    cwd: string,
    account?: HarnessAccountContext,
    toolGateway?: ToolGatewayConfig,
    disabledFeatures: ReadonlyArray<string> = [],
    steps: InspectionSteps = untrackedSteps
  ): Promise<CodexClient> => {
    steps.enter("locate codex")
    const command = locateCodex(definition)
    steps.enter("shell environment")
    const parentEnv = { ...(await environment.envFor(cwd)) }
    if (account?.oauth) delete parentEnv.OPENAI_API_KEY
    steps.enter("spawn app-server")
    const request: CodexSpawnRequest = {
      command,
      cwd,
      disabledFeatures,
      env: {
        ...withoutEnv(parentEnv, account?.unsetEnv),
        ...account?.env,
        ...(toolGateway === undefined
          ? {}
          : {
              CODEVISOR_MCP_GATEWAY_TOKEN: toolGateway.bearerToken,
              HERDMAN_MCP_GATEWAY_TOKEN: toolGateway.bearerToken
            })
      }
    }
    const open = async (oauth = account?.oauth) => {
      const client = await connector(request)
      try {
        return await initializeClient(client, oauth, steps)
      } catch (cause) {
        client.close()
        throw cause
      }
    }
    if (config.acquire === undefined) return open()
    return config.acquire(request, account, open)
  }

  const listHarnessSessionTitles = async (
    definition: HarnessDefinition,
    sessions: ReadonlyArray<AgentSessionSummary>,
    account?: HarnessAccountContext
  ): Promise<ReadonlyArray<HarnessSessionTitle>> => {
    if (sessions.length === 0) return []
    const client = await connect(definition, sessions[0]!.cwd, account)
    const remaining = new Set(sessions.map((session) => session.sessionId))
    const titles: HarnessSessionTitle[] = []
    try {
      for (const archived of [false, true]) {
        let cursor: string | undefined
        for (let page = 0; page < 50 && remaining.size > 0; page += 1) {
          const response: unknown = await client.request("thread/list", {
            archived,
            limit: 100,
            sortKey: "updated_at",
            ...(cursor === undefined ? {} : { cursor })
          })
          if (!isRecord(response) || !Array.isArray(response.data)) break
          for (const value of response.data) {
            if (!isRecord(value) || typeof value.id !== "string" || !remaining.has(value.id)) {
              continue
            }
            remaining.delete(value.id)
            const title = codexThreadTitle(value)
            titles.push({ sessionId: value.id, ...(title === undefined ? {} : { title }) })
          }
          const next = typeof response.nextCursor === "string" ? response.nextCursor : undefined
          if (next === undefined || next.length === 0 || next === cursor) break
          cursor = next
        }
      }
      return titles
    } finally {
      client.close()
    }
  }

  const startSession = makeStartSession({ connect, environment, readConfigFile })

  return {
    createSession: (
      definition,
      cwd,
      emit,
      account,
      toolGateway,
      sessionOptions
    ): Effect.Effect<CreatedAgentSession, AgentRuntimeError> =>
      adapterSession("createSession", async () => {
        const session = await startSession(
          definition,
          cwd,
          emit,
          undefined,
          account,
          toolGateway,
          sessionOptions
        )
        return {
          handle: handleFor(session),
          metadata: {
            configOptions: configOptionsFor(session),
            modes: modesFor(session),
            sessionId: session.key,
            ...(session.skills === undefined ? {} : { skills: codexSessionSkills(session.skills) }),
            supportsGoals: true
          }
        }
      }),
    id: "codex",
    loadSession: (
      definition,
      agentSessionId,
      cwd,
      emit,
      account,
      toolGateway,
      sessionOptions
    ): Effect.Effect<LoadedAgentSession, AgentRuntimeError> =>
      adapterSession("loadSession", async () => {
        const session = await startSession(
          definition,
          cwd,
          emit,
          agentSessionId,
          account,
          toolGateway,
          sessionOptions
        )
        return {
          handle: handleFor(session),
          metadata: {
            configOptions: configOptionsFor(session),
            modes: modesFor(session),
            sessionId: session.key,
            ...(session.skills === undefined ? {} : { skills: codexSessionSkills(session.skills) }),
            supportsGoals: true
          },
          sessionId: session.key
        }
      }),
    listAgentSessions: async (definition, account, options) => {
      const fallback = await scanAgentSessions(options?.limit)
      if (options?.titles === false) return fallback
      try {
        return preferHarnessSessionTitles(
          fallback,
          await listHarnessSessionTitles(definition, fallback, account)
        )
      } catch {
        return fallback
      }
    },
    readUsageLimits: (definition, cwd, account) =>
      adapterPromise("readUsageLimits", async () => {
        const client = await connect(definition, cwd, account)
        try {
          return codexUsageLimitsFrom(await client.request("account/rateLimits/read", {}))
        } catch (error) {
          return {
            detail:
              error instanceof Error
                ? error.message
                : "Codex account usage limits are unavailable.",
            fetchedAt: isoTimestamp(),
            harnessId: "codex",
            state: "unavailable" as const,
            windows: []
          }
        } finally {
          client.close()
        }
      }),
    readiness: (definition) => {
      const installed = codexCandidates(definition).some((candidate) =>
        environment.executableExists(candidate, environment.env)
      )
      return installed
        ? { state: "ready" }
        : { detail: "CLI not found on PATH", state: "unavailable" }
    }
  }
}

const initializeClient = async (
  client: CodexClient,
  oauth: HarnessAccountContext["oauth"],
  steps: InspectionSteps
): Promise<CodexClient> => {
  steps.enter("initialize")
  await client.request("initialize", {
    capabilities: { experimentalApi: true },
    clientInfo: { name: "Codevisor", title: "Codevisor", version: "0.1.0" }
  })
  client.notify("initialized")
  if (oauth === undefined) return client

  return connectSharedCodexAccount(client, oauth, steps)
}

import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"

import {
  getSessionInfo as sdkGetSessionInfo,
  listSessions as sdkListSessions,
  query as sdkQuery
} from "@anthropic-ai/claude-agent-sdk"
import {
  adapterPromise,
  adapterSession,
  listClaudeAgentSessions,
  preferHarnessSessionTitles,
  type AgentProvider,
  type AgentRuntimeError,
  type AgentSessionSummary,
  type CreatedAgentSession,
  type HarnessDefinition,
  type LoadedAgentSession,
  type ProviderEnvironment
} from "@codevisor/agent-runtime"
import { Effect } from "effect"

import { metadataFor, resolveClaudeModel } from "./models.js"
import { managedQuery, stopClaudeProcess, type OpenClaudeQuery } from "./query-process.js"
import { claudeSessionHandle } from "./session-handle.js"
import { claudeSessionTitle } from "./session-titles.js"
import type { ClaudeQuery, ClaudeQueryFn } from "./session.js"
import { makeStartSession } from "./start-session.js"
import { nodeSubagentTranscripts, type SubagentTranscripts } from "./subagent-transcripts.js"
import { claudeUsageLimitsFrom, claudeUsageUnavailable, readClaudeOAuthUsage } from "./usage.js"
import { compareVersions } from "./versions.js"

const MINIMUM_CLAUDE_VERSION = "2.0.0"

export interface ClaudeProviderConfig {
  readonly queryFn?: ClaudeQueryFn
  readonly openQuery?: OpenClaudeQuery
  readonly getSessionInfo?: typeof sdkGetSessionInfo
  readonly listSdkSessions?: typeof sdkListSessions
  readonly scanAgentSessions?: (limit?: number) => Promise<ReadonlyArray<AgentSessionSummary>>
  readonly readFile?: (path: string) => string | undefined
  readonly subagentTranscripts?: (configDir: string) => SubagentTranscripts
  readonly checkVersion?: (claudePath: string) => Promise<string>
  readonly fetch?: typeof fetch
}

export const makeClaudeProvider = (
  environment: ProviderEnvironment,
  config: ClaudeProviderConfig = {}
): AgentProvider => {
  const queryFn = config.queryFn ?? queryFor(config.openQuery)
  const getSessionInfo = config.getSessionInfo ?? sdkGetSessionInfo
  const listSdkSessions = config.listSdkSessions ?? sdkListSessions
  const scanAgentSessions =
    config.scanAgentSessions ??
    ((limit) => listClaudeAgentSessions(limit === undefined ? {} : { limit }))
  const readFile =
    config.readFile ??
    ((path: string): string | undefined => {
      try {
        return readFileSync(path, "utf8")
      } catch {
        return undefined
      }
    })
  const checkVersion = config.checkVersion ?? runClaudeVersion
  const versionCache = new Map<string, string>()

  const locateClaude = (definition: HarnessDefinition): string => {
    const binary = definition.detectBinaries[0] ?? "claude"
    const located = environment.locateExecutable(binary, environment.env)
    if (located === undefined) {
      throw new Error(`${binary} not found on PATH`)
    }
    return located
  }

  const guardVersion = async (claudePath: string): Promise<string> => {
    let version = versionCache.get(claudePath)
    if (version === undefined) {
      version = await checkVersion(claudePath)
      versionCache.set(claudePath, version)
    }
    if (compareVersions(version, MINIMUM_CLAUDE_VERSION) < 0) {
      throw new Error(
        `Claude Code ${version} is older than the required ${MINIMUM_CLAUDE_VERSION}. Update with: claude update`
      )
    }
    return version
  }

  const startSession = makeStartSession({
    environment,
    fetch: config.fetch ?? fetch,
    getSessionInfo,
    guardVersion,
    locateClaude,
    queryFn,
    readFile,
    subagentTranscripts: config.subagentTranscripts ?? nodeSubagentTranscripts
  })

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
          handle: claudeSessionHandle(session),
          metadata: {
            sessionId: session.key,
            ...metadataFor(session),
            ...(session.skills.snapshot === undefined ? {} : { skills: session.skills.snapshot })
          }
        }
      }),
    id: "claude",
    listAgentSessions: async (_definition, _account, options) => {
      const fallback = await scanAgentSessions(options?.limit)
      if (options?.titles === false) return fallback
      try {
        const sessions = await listSdkSessions()
        return preferHarnessSessionTitles(
          fallback,
          sessions.map((session) => {
            const title = claudeSessionTitle(session)
            return { sessionId: session.sessionId, ...(title === undefined ? {} : { title }) }
          })
        )
      } catch {
        return fallback
      }
    },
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
          handle: claudeSessionHandle(session),
          metadata: {
            sessionId: session.key,
            ...metadataFor(session),
            ...(session.skills.snapshot === undefined ? {} : { skills: session.skills.snapshot })
          },
          sessionId: session.key
        }
      }),
    reconcileConfigValue: (option, value) => {
      if (option.category !== "model" && option.id !== "model") return undefined
      const offered = option.options.flatMap((entry) =>
        "value" in entry ? [entry] : entry.options
      )
      return resolveClaudeModel(offered, value)?.value
    },
    readUsageLimits: (definition, cwd, account) =>
      adapterPromise("readUsageLimits", async () => {
        const envToken = account?.env?.CLAUDE_CODE_OAUTH_TOKEN
        if (envToken !== undefined) {
          try {
            return await readClaudeOAuthUsage(envToken, config.fetch)
          } catch (error) {
            return claudeUsageUnavailable(error)
          }
        }
        const session = await startSession(
          definition,
          cwd,
          () => Promise.resolve(),
          undefined,
          account
        )
        let timeout: ReturnType<typeof setTimeout> | undefined
        try {
          const usage = await Promise.race([
            session.q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(),
            new Promise<never>(
              (_, reject) =>
                (timeout = setTimeout(
                  () => reject(new Error("Claude usage request timed out")),
                  10_000
                ))
            )
          ])
          return claudeUsageLimitsFrom(usage)
        } catch (error) {
          return claudeUsageUnavailable(error)
        } finally {
          if (timeout !== undefined) clearTimeout(timeout)
          await stopClaudeProcess(session)
        }
      }),
    readiness: (definition) => {
      const installed = definition.detectBinaries.some((binary) =>
        environment.executableExists(binary, environment.env)
      )
      return installed
        ? { state: "ready" }
        : { detail: "CLI not found on PATH", state: "unavailable" }
    }
  }
}

const queryFor = (openQuery: OpenClaudeQuery | undefined): ClaudeQueryFn => {
  if (openQuery) return managedQuery(openQuery, withQueuedMessageCancel)
  return (input) => withQueuedMessageCancel(sdkQuery(input))
}

/* v8 ignore start */
const withQueuedMessageCancel = (q: ReturnType<typeof sdkQuery>): ClaudeQuery =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  q as ReturnType<typeof sdkQuery> & Pick<ClaudeQuery, "cancelAsyncMessage">

const runClaudeVersion = (claudePath: string): Promise<string> =>
  new Promise((resolvePromise, rejectPromise) => {
    execFile(claudePath, ["--version"], { timeout: 5000 }, (error, stdout) => {
      if (error !== null) {
        rejectPromise(new Error(`claude --version failed: ${error.message}`))
        return
      }
      const match = /(\d+\.\d+\.\d+)/.exec(stdout)
      if (match?.[1] === undefined) {
        rejectPromise(new Error(`Could not parse claude version from: ${stdout.trim()}`))
        return
      }
      resolvePromise(match[1])
    })
  })
/* v8 ignore stop */

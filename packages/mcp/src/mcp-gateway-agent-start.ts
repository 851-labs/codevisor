import { withRunningThoughtLevel } from "@codevisor/agent-runtime"
import {
  AGENT_START,
  CHOSEN_MODE,
  modeForStartedAgent,
  modesIn,
  withoutModeChoices,
  type AgentCallerDefaults,
  type AgentProjectSource,
  type ModeChoices,
  type SessionSummary
} from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"

import type { ExternalClient } from "./mcp-gateway-catalog.js"
import { isRecord } from "./mcp-guards.js"
import { run } from "./mcp-support.js"

export interface AgentStartCaller {
  readonly sessionId: string
  readonly projectId?: string | undefined
  readonly client?: ExternalClient | undefined
}

const unreadableChat =
  "This chat's permission mode couldn't be read, so no agent was started on the other machine"

export const withCallerDefaults = async (
  db: CodevisorDatabaseService,
  caller: AgentStartCaller,
  path: string,
  args: unknown
): Promise<unknown> => {
  if (path !== AGENT_START || !isRecord(args)) return args
  if (caller.client !== undefined) return withExternalDefaults(db, caller.projectId, args)

  const session = await run(db.getSessionSummary(caller.sessionId)).catch(() => undefined)
  if (session === undefined) throw new Error(unreadableChat)

  const defaults = await callerDefaults(db, session, args["project"], args["harness"])
  return { ...args, callerDefaults: defaults }
}

const withExternalDefaults = async (
  db: CodevisorDatabaseService,
  projectId: string | undefined,
  args: Readonly<Record<string, unknown>>
): Promise<unknown> => {
  if ("callerDefaults" in args) return args
  const wanted = typeof args["project"] === "string" ? args["project"] : projectId
  if (wanted === undefined || args["checkout"] === "none") return args

  const project = await projectSource(db, wanted.toLowerCase())
  if (project === undefined) return args
  return { ...args, callerDefaults: { project } }
}

const callerDefaults = async (
  db: CodevisorDatabaseService,
  caller: SessionSummary,
  wantedProject: unknown,
  wantedHarness: unknown
): Promise<AgentCallerDefaults> => {
  const runtime = await run(db.getSessionRuntimeState(caller.id))
  const configSelections = withRunningThoughtLevel(
    startedAgentChoices(caller, runtime, wantedHarness ?? caller.harnessId),
    runtime
  )
  const project = await projectSource(db, projectKey(caller, wantedProject))
  return {
    harness: caller.harnessId,
    ...(configSelections === undefined ? {} : { configSelections }),
    ...(project === undefined ? {} : { project })
  }
}

const startedAgentChoices = (
  { configSelections, harnessId }: SessionSummary,
  runtime: unknown,
  wantedHarness: unknown
): ModeChoices | undefined => {
  const mode = modeForStartedAgent(configSelections, modesIn(runtime), wantedHarness === harnessId)
  if (configSelections === undefined) return undefined
  const others = withoutModeChoices(configSelections)
  return mode === undefined ? others : { ...others, [CHOSEN_MODE]: mode }
}

const projectKey = (caller: SessionSummary, wantedProject: unknown): string =>
  (typeof wantedProject === "string" ? wantedProject : caller.projectId).toLowerCase()

const projectSource = async (
  db: CodevisorDatabaseService,
  key: string
): Promise<AgentProjectSource | undefined> => {
  const projects = await run(db.listProjects)
  const project = projects.find(
    (candidate) => candidate.id.toLowerCase() === key || candidate.name.toLowerCase() === key
  )
  if (project?.repoUrl === undefined) return undefined
  return { name: project.name, repoUrl: project.repoUrl }
}

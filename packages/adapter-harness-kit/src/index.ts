import { randomUUID } from "node:crypto"
import { resolve } from "node:path"

import {
  AgentRuntimeError,
  adapterSession,
  locateHarnessBinary,
  withoutEnv,
  type AgentProvider,
  type CreateSessionOptions,
  type HarnessAccountContext,
  type HarnessDefinition,
  type ProviderEnvironment,
  type RuntimeEmit
} from "@codevisor/agent-runtime"
import { trackProcessTree } from "@codevisor/processes"
import { createSessionManager, type SessionManager, type SessionKey } from "@lil-tech/harness-kit"
import { createCodex } from "@lil-tech/harness-kit/codex"

import { digest, openReferences } from "./references.js"
import { makeHandle } from "./session.js"

interface WorkerScope {
  readonly executable: string
  readonly env: NodeJS.ProcessEnv
  readonly account: string
  readonly cwd: string
}

interface Group {
  readonly manager: SessionManager<"codex">
  readonly sessions: Set<string>
}

const makeHarnessKitProvider = (
  environment: ProviderEnvironment,
  dataDir: string
): AgentProvider => {
  const groups = new Map<string, Group>()

  const open = async (
    definition: HarnessDefinition,
    cwd: string,
    emit: RuntimeEmit,
    account: HarnessAccountContext | undefined,
    options: CreateSessionOptions | undefined,
    resumeId?: string
  ) => {
    checkOptions(account, options)
    const scope = await launchScope(environment, definition, cwd, account)
    const key: SessionKey<"codex"> = {
      agent: "codex",
      cwd: scope.cwd,
      id: resumeId ?? randomUUID()
    }
    const store = openReferences(dataDir, scope.account)
    if (resumeId !== undefined) store.validate(key)
    else if (options?.inspectionSteps === undefined) store.create(key)

    const groupId = digest([
      scope.account,
      scope.cwd,
      scope.executable,
      Object.entries(scope.env).toSorted(([left], [right]) => left.localeCompare(right))
    ])
    const group = groups.get(groupId) ?? newGroup(scope, store)
    if (group.sessions.has(key.id)) throw unsupported("This chat is already open.")

    const chat = group.manager.session(key)
    group.sessions.add(key.id)
    groups.set(groupId, group)
    const handle = makeHandle(chat, emit, async () => {
      group.sessions.delete(key.id)
      if (group.sessions.size !== 0) return
      groups.delete(groupId)
      await group.manager.close()
    })
    return { handle, metadata: { sessionId: key.id, configOptions: [] } }
  }

  return {
    id: "harness-kit",
    readiness: (definition) => {
      if (locateHarnessBinary(definition, environment) === undefined)
        return { state: "unavailable", detail: "Install Codex to use Harness Kit." }
      return { state: "ready" }
    },
    createSession: (definition, cwd, emit, account, _gateway, options) =>
      adapterSession("createSession", () => open(definition, cwd, emit, account, options)),
    loadSession: (definition, sessionId, cwd, emit, account, _gateway, options) =>
      adapterSession("loadSession", async () => {
        const session = await open(definition, cwd, emit, account, options, sessionId)
        return { ...session, sessionId }
      })
  }
}

const launchScope = async (
  environment: ProviderEnvironment,
  definition: HarnessDefinition,
  cwd: string,
  account: HarnessAccountContext | undefined
): Promise<WorkerScope> => {
  const executable = locateHarnessBinary(definition, environment)
  if (executable === undefined) throw unsupported("Codex is not installed.")

  const parent = await environment.envFor(cwd)
  const env = { ...withoutEnv(parent, account?.unsetEnv), ...account?.env }
  const identity = digest([account?.id, env.HOME, env.CODEX_HOME])
  return { executable, env, account: identity, cwd: resolve(cwd) }
}

const newGroup = (scope: WorkerScope, store: ReturnType<typeof openReferences>): Group => {
  const manager = createSessionManager({
    adapters: {
      codex: () =>
        createCodex({
          executable: scope.executable,
          env: scope.env,
          sandbox: "read-only",
          approvalPolicy: "never",
          onSpawn: (pid) => {
            void trackProcessTree(pid).catch(() => undefined)
          }
        })
    },
    store,
    policies: { codex: { strategy: "shared" } },
    onError: (error) => console.warn("[harness-kit]", error.code)
  })
  return { manager, sessions: new Set() }
}

const checkOptions = (account?: HarnessAccountContext, options?: CreateSessionOptions) => {
  const shared = account?.oauth !== undefined || account?.beforeTurn !== undefined
  if (shared || account?.profileKind === "managed")
    throw unsupported("Use the default local Codex account with Harness Kit.")
  if (options?.bot) throw unsupported("Use regular Codex for bots.")
  if (options?.forkFrom !== undefined) throw unsupported("Use regular Codex to fork a chat.")
  if (options?.resumeInterruptedTurn !== undefined)
    throw unsupported("Harness Kit cannot replay an interrupted turn.")
}

const unsupported = (message: string) =>
  new AgentRuntimeError({ operation: "openSession", message })

export { makeHarnessKitProvider }

export {
  harnessKitSelection,
  kitAcpWire,
  kitClaudeQuery,
  kitCodexClient,
  makeKitCodexPool,
  makeKitServerPool
} from "./native.js"

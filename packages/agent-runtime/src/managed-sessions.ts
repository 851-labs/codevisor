import { createHash } from "node:crypto"

import { createSessionManager, type ProviderManagerOptions } from "@lil-tech/harness-kit"
import { Effect } from "effect"

import type { AgentRuntimeConfig, ProviderFactory } from "./agent-runtime-types.js"
import { harnessCatalog } from "./harness-catalog.js"
import {
  sessionDriver,
  deliverSessionEvent,
  type ChatProtocol,
  type StartContext
} from "./session-driver.js"
import {
  AgentRuntimeError,
  runtimeError,
  type AgentProvider,
  type ProviderId,
  type RuntimeEventSink
} from "./types.js"

type Managed = NonNullable<AgentProvider["managedSessions"]>

const withSessions = (
  factory: ProviderFactory,
  enabled: boolean,
  policy: Managed["policy"] = { strategy: "per-session" },
  harnesses?: Managed["harnesses"]
): ProviderFactory => {
  if (!enabled) return factory
  return (environment) => {
    const provider = factory(environment)
    const worker = policy.strategy === "per-session" ? () => provider : () => factory(environment)
    return {
      ...provider,
      managedSessions: { worker, policy, ...(harnesses && { harnesses }) }
    }
  }
}

const makeManagedSessions = (
  config: AgentRuntimeConfig,
  providers: ReadonlyMap<ProviderId, AgentProvider>
) => {
  const workers: Record<string, ProviderManagerOptions<ChatProtocol>["providers"][string]> = {}
  const policies: Record<string, NonNullable<AgentProvider["managedSessions"]>["policy"]> = {}
  for (const definition of harnessCatalog) {
    const managed = providers.get(definition.provider)?.managedSessions
    if (!managed || definition.disabledReason !== undefined) continue
    if (managed.harnesses && !managed.harnesses.includes(definition.id)) continue
    workers[definition.id] = () => sessionDriver(definition, managed.worker())
    policies[definition.id] = managed.policy
  }
  if (!Object.keys(workers).length) return undefined

  const manager = createSessionManager<ChatProtocol>({
    providers: workers,
    policies,
    ...(config.onSessionActivity && { onActivity: config.onSessionActivity })
  })

  const open = (
    agent: string,
    cwd: string,
    sink: RuntimeEventSink,
    supplied: StartContext,
    id?: string
  ) =>
    managedEffect(id === undefined ? "createSession" : "loadSession", async (signal) => {
      const previous = id === undefined ? undefined : manager.get(id)
      const context =
        previous?.key.agent === agent && previous.metadata.bot
          ? { ...supplied, options: { ...supplied.options, bot: true } }
          : supplied
      const parent = context.options?.forkFrom
      const session = await manager.open({
        agent,
        cwd,
        context,
        signal,
        scope: launchScope(context),
        ...(context.toolGateway && {
          bindingKey: digest([context.toolGateway.name, context.toolGateway.url])
        }),
        ...(id === undefined ? {} : { id }),
        ...(parent === undefined ? {} : { forkFrom: parent }),
        onEvent: deliverSessionEvent(sink)
      })
      return session.metadata.metadata
    })

  const loaded = () =>
    Array.from(manager.sessions(), (session) => {
      const harnessAccountId = session.metadata.harnessAccountId
      return {
        sessionId: session.key.id,
        harnessId: session.key.agent,
        ...(harnessAccountId === undefined ? {} : { harnessAccountId }),
        resumable: session.resumable
      }
    })

  return {
    handles: (id: string) => Object.hasOwn(workers, id),
    get: (id: string) => manager.get(id),
    close: () => manager.close(),
    loaded,
    open
  }
}

const digest = (parts: ReadonlyArray<unknown>) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex")

const launchScope = ({ account, toolGateway, options }: StartContext) =>
  digest([
    account?.id,
    account?.profileKind,
    Object.entries(account?.env ?? {}).toSorted(([a], [b]) => a.localeCompare(b)),
    account?.unsetEnv?.toSorted(),
    toolGateway?.bearerToken,
    options?.bot === true
  ])

const managedEffect = <T>(operation: string, run: (signal: AbortSignal) => Promise<T>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => {
      if (cause instanceof AgentRuntimeError) return cause
      return runtimeError(operation, cause)
    }
  })

export { makeManagedSessions, managedEffect, withSessions }

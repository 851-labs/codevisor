import { SANDBOX_STATEMENT_VERSION } from "@codevisor/api"
import { chatCipher, fromBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import {
  cloudChat,
  cloudChatSessionState,
  runnerWorkspace,
  sandboxConsent
} from "@codevisor/cloud-db/schema"
import { and, asc, eq, gt, inArray } from "drizzle-orm"

import type { CloudEnv } from "../../env.js"
import { parseStoredSandbox } from "../../sandboxes/records.js"
import { runnerHost } from "../../sandboxes/runner-setup.js"
import { sandboxServices, type SandboxServices } from "../../sandboxes/services.js"
import { afterCommit } from "../chat-routes.js"
import { assignedWorkspace, loadSession, type SessionAccess } from "../machine-session.js"
import { deliverPrompt, deliveryKey } from "../prompt-delivery.js"
import { assignedSession } from "../runner-agent-assignment.js"
import { clockRun } from "./clock.js"
import { deliver, ingest, type EventTarget } from "./event-delivery.js"
import { eventStore, subscriptionKey, type EventState, type Watch } from "./event-state.js"
import { leaseMs, runPluginSource, type EventBatch, type PluginScope } from "./plugin-sources.js"

export const eventIntervalMs = 5_000

interface Destination {
  readonly userId: string
  readonly deviceId: string
  readonly chatId: string
  readonly workspaceId: string
  readonly sandboxId: string
}

interface Assignment extends Destination, SessionAccess {}

interface Incoming {
  readonly watch: Watch
  readonly batch: EventBatch
}

const pageSize = 100

export const runManagedEvents = async (env: CloudEnv, signal: AbortSignal) => {
  if (!env.sandboxRuntime) return
  const services = sandboxServices(env)
  let after: string | undefined
  while (!signal.aborted) {
    const page = await destinations(env.DB, after)
    for (const destination of page) {
      if (signal.aborted) return
      const scope = {
        env,
        services,
        signal,
        userId: destination.userId,
        deviceId: destination.deviceId
      }
      await tick(scope, destination).catch(() => {
        console.error("Could not process managed chat events", destination.chatId)
      })
    }
    if (page.length < pageSize) return
    after = page.at(-1)?.chatId
  }
}

const destinations = (db: CloudQueries, after: string | undefined) =>
  db
    .selectDistinct({
      userId: cloudChat.userId,
      deviceId: cloudChat.deviceId,
      chatId: cloudChat.chatId,
      workspaceId: runnerWorkspace.id,
      sandboxId: runnerWorkspace.sandboxId
    })
    .from(cloudChatSessionState)
    .innerJoin(cloudChat, eq(cloudChat.chatId, cloudChatSessionState.chatId))
    .innerJoin(
      runnerWorkspace,
      and(
        eq(runnerWorkspace.userId, cloudChat.userId),
        eq(runnerWorkspace.id, cloudChat.workspaceId)
      )
    )
    .innerJoin(
      sandboxConsent,
      and(
        eq(sandboxConsent.userId, cloudChat.userId),
        eq(sandboxConsent.statementVersion, SANDBOX_STATEMENT_VERSION)
      )
    )
    .where(
      and(
        inArray(cloudChatSessionState.stateKey, [subscriptionKey, deliveryKey]),
        after ? gt(cloudChat.chatId, after) : undefined
      )
    )
    .orderBy(asc(cloudChat.chatId))
    .limit(pageSize)

const tick = async (scope: PluginScope, destination: Destination) => {
  const { userId, workspaceId, sandboxId } = destination
  const workspace = await scope.services.store.workspaces.get(userId, workspaceId, sandboxId)
  if (!workspace) return
  const cipher = await chatCipher(fromBase64Url(workspace.chatKey))
  const assignment = { ...destination, cipher }
  const result = await updateChat(scope, assignment)
  if (!result) return

  for (const watch of result.claimed) {
    const run = runPluginSource(scope, watch, async (batch) => {
      const committed = await updateChat(scope, assignment, { watch, batch })
      return committed?.active === true
    })
    scope.services.runtime.detach(
      run.catch(() => {
        if (!scope.signal.aborted)
          console.warn("Managed plugin event source interrupted", watch.subscription.id)
      })
    )
  }
}

const updateChat = async (scope: PluginScope, assignment: Assignment, incoming?: Incoming) => {
  const { env, services, signal } = scope
  signal.throwIfAborted()
  const result = await env.DB.transaction(async (tx) => {
    const target = await lockedTarget(tx, services, assignment)
    if (!target) return undefined
    const before = await target.store.load()
    const update = await processEvents(target, before, incoming)
    if (!update) return undefined
    const delivery = await deliver(target, before, update.state)
    return { ...update, delivery, paused: target.paused }
  })
  if (!result) return undefined
  if (result.delivery) {
    const { revision, command } = result.delivery
    await afterCommit(env, undefined, assignment, assignment.cipher, revision, command)
  }
  if (!result.paused && !result.delivery?.command)
    await deliverPrompt(env, undefined, assignment, true)
  return result
}

const lockedTarget = async (
  tx: CloudQueries,
  services: SandboxServices,
  assignment: Assignment
): Promise<EventTarget | undefined> => {
  const { workspaceId, sandboxId, userId, deviceId } = assignment
  const loaded = await loadSession(tx, assignment, "update")
  if (loaded.chat.workspaceId !== workspaceId || loaded.session.isArchived) return undefined

  const placement = await assignedWorkspace(tx, userId, deviceId, workspaceId)
  if (!placement || placement.sandboxId !== sandboxId) return undefined
  const sandbox = parseStoredSandbox(placement.record)
  const managed =
    sandbox.runner &&
    runnerHost(sandbox, sandbox.platform) &&
    sandbox.id === sandboxId &&
    sandbox.workspaceId === workspaceId &&
    sandbox.state === "ready" &&
    !sandbox.cancelled &&
    (sandbox.remoteProjectId ?? sandbox.runner.projectId).toLowerCase() ===
      loaded.session.projectId.toLowerCase()
  if (!managed) return undefined

  const [consent] = await tx
    .select({ version: sandboxConsent.statementVersion })
    .from(sandboxConsent)
    .where(eq(sandboxConsent.userId, userId))
    .for("share")
  if (consent?.version !== SANDBOX_STATEMENT_VERSION) return undefined
  const paused = !!sandbox.power || !!sandbox.replacingDevice
  if (!paused) await assignedSession(tx, assignment)
  return {
    ...loaded,
    tx,
    paused,
    store: eventStore(tx, assignment),
    now: services.runtime.clock.now()
  }
}

const processEvents = async (target: EventTarget, before: EventState, incoming?: Incoming) => {
  const claimed: Watch[] = []
  if (incoming) {
    const { watch, batch } = incoming
    const subId = watch.subscription.id
    const current = before.watches.find(({ subscription }) => subscription.id === subId)
    if (!current || current.nextAt !== watch.nextAt || current.subscription.pausedReason)
      return undefined
    const state = await ingest(target, before, current, batch)
    const active = state.watches.some(
      ({ subscription }) => subscription.id === subId && !subscription.pausedReason
    )
    return { state, claimed, active }
  }

  let state = before
  for (const watch of before.watches) {
    if (watch.nextAt > target.now || watch.subscription.pausedReason) continue
    if (watch.mode === "clock") {
      const batch = clockRun(watch, target.now)
      if (batch) state = await ingest(target, state, watch, batch)
      continue
    }
    const lease = { ...watch, nextAt: target.now + leaseMs(watch) }
    claimed.push(lease)
    state = { ...state, watches: state.watches.map((item) => (item === watch ? lease : item)) }
  }
  return { state, claimed, active: false }
}

import {
  FLEET_FEED_PATH,
  FLEET_SESSION_EVENT_PATH,
  FLEET_THREAD_MESSAGE_PATH
} from "@codevisor/api"
import type { CodevisorDatabaseService, FleetMessage } from "@codevisor/db"

import { run, swallowError } from "../server-context.js"
import { makeKeyedDrains } from "./keyed-drains.js"
import { PeerAnswerError, type MachineLink } from "./machine-link.js"

export interface FleetOutbox {
  readonly flush: () => Promise<void>
  readonly expire: () => Promise<void>
}

export interface FleetOutboxOptions {
  readonly db: CodevisorDatabaseService
  readonly machines: MachineLink
  readonly now: () => number
  readonly wakeMachine?: ((id: string) => Promise<void>) | undefined
  readonly attemptSignal?: () => AbortSignal
}

export interface FleetLink {
  readonly machines: MachineLink
  readonly outbox: FleetOutbox
}

export const FLEET_MESSAGE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000
export const FLEET_DELIVERY_MEMORY_MS = 30 * 24 * 60 * 60 * 1_000
export const FLEET_OUTBOX_RETRY_MS = 30_000
export const FLEET_ATTEMPT_TIMEOUT_MS = 60_000

export const makeFleetOutbox = (options: FleetOutboxOptions): FleetOutbox => {
  const destinations = makeKeyedDrains((machineId) => drainDestination(options, machineId))
  const expire = (): Promise<void> => run(options.db.expireFleetBefore(expiryCutoff(options)))
  let pending: Promise<void> | undefined
  const discover = async (): Promise<void> => {
    pending = undefined
    await expire()
    const ids = await run(options.db.listFleetDestinations)
    if (ids.length === 0) return
    const peers = await options.machines.list()
    const offline = new Set(peers.filter((peer) => !peer.online).map((peer) => peer.id))
    const deliver = async (id: string) => {
      if (offline.has(id)) return
      if (options.machines.isGone(id)) return run(options.db.deleteFleetDestination(id))
      await destinations.drain(id)
    }
    await Promise.all(ids.map(deliver))
  }
  const flush = (): Promise<void> => {
    pending ??= Promise.resolve().then(discover)
    return pending
  }
  return { flush, expire }
}

const links = new WeakMap<CodevisorDatabaseService, FleetLink>()

export const flushKnownDestinations = (db: CodevisorDatabaseService): void => {
  void links.get(db)?.outbox.flush().catch(swallowError)
}

export const fleetLinkFor = (services: {
  readonly db: CodevisorDatabaseService
  readonly machines?: MachineLink | undefined
  readonly sandboxes?: { readonly wakeMachine?: (id: string) => Promise<void> } | undefined
}): FleetLink | undefined => {
  const machines = services.machines
  if (machines === undefined) return undefined
  const current = links.get(services.db)
  if (current?.machines === machines) return current
  const link = {
    machines,
    outbox: makeFleetOutbox({
      db: services.db,
      machines,
      wakeMachine: services.sandboxes?.wakeMachine,
      now: Date.now
    })
  }
  links.set(services.db, link)
  return link
}

export const forgetOldFleetDeliveries = (
  services: { readonly db: CodevisorDatabaseService },
  now: number = Date.now()
): Promise<void> =>
  run(services.db.pruneFleetDeliveries(new Date(now - FLEET_DELIVERY_MEMORY_MS).toISOString()))

const drainDestination = async (options: FleetOutboxOptions, machineId: string) => {
  for (;;) {
    const message = await run(options.db.nextFleetMessageFor(machineId, expiryCutoff(options)))
    if (message === undefined || !(await settled(options, message))) return
    await run(options.db.deleteFleetMessage(message.id))
  }
}

const settled = async (options: FleetOutboxOptions, message: FleetMessage): Promise<boolean> => {
  try {
    const { machineId, path, args, origin } = message
    await options.machines.invoke(machineId, path, args, origin, attemptSignal(options))
    return true
  } catch (cause) {
    if (refusedForGood(cause, message)) return true
    if (worthWaking(message)) {
      await options.wakeMachine?.(message.machineId).catch(swallowError)
    }
    return false
  }
}

const worthWaking = ({ path, args, machineId }: FleetMessage): boolean => {
  if (path === FLEET_FEED_PATH) return listOf(args.wakes).includes(machineId)
  return path === FLEET_SESSION_EVENT_PATH || path === FLEET_THREAD_MESSAGE_PATH
}

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : [])

const RETRYABLE_REFUSALS = new Set([408, 425, 429])

const refusedForGood = (cause: unknown, { path }: FleetMessage): boolean => {
  if (!(cause instanceof PeerAnswerError) || RETRYABLE_REFUSALS.has(cause.status)) return false
  if (path === FLEET_FEED_PATH) return true
  return cause.status >= 400 && cause.status < 500
}

const attemptSignal = (options: FleetOutboxOptions): AbortSignal =>
  options.attemptSignal?.() ?? AbortSignal.timeout(FLEET_ATTEMPT_TIMEOUT_MS)

const expiryCutoff = (options: FleetOutboxOptions): string =>
  new Date(options.now() - FLEET_MESSAGE_MAX_AGE_MS).toISOString()

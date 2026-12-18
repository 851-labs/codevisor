import { listProcessIdentities, processTree, sameProcess, stopProcesses } from "./index.mjs"

/**
 * @param {import('./index.mjs').ProcessIdentity} entry
 * @returns {import('./index.mjs').ProcessIdentity}
 */
const identity = (entry) => ({
  pid: entry.pid,
  ppid: entry.ppid,
  pgid: entry.pgid,
  startedAt: Buffer.from(entry.startedAt).toString(),
  state: Buffer.from(entry.state).toString()
})

/**
 * @param {number} pid
 * @param {import('./index.mjs').ProcessIdentity[]} table
 * @param {boolean} detached
 */
const initialState = (pid, table, detached) => {
  const root = table.find((entry) => entry.pid === pid)
  const group = root?.pgid === pid || detached
  const descendants = new Set(processTree(table, [pid]).map((entry) => entry.pid))
  return {
    owner: root === undefined ? undefined : identity(root),
    group: group && table.some((entry) => entry.pgid === pid && !entry.state.startsWith("Z")),
    known: new Map(
      table
        .filter(
          (entry) =>
            !entry.state.startsWith("Z") &&
            (descendants.has(entry.pid) || (group && entry.pgid === pid))
        )
        .map((entry) => [entry.pid, identity(entry)])
    )
  }
}

/** @type {Set<Map<number, import('./index.mjs').ProcessIdentity>>} */
const ownedTrees = new Set()
/** @type {Set<() => void>} */
const ownershipListeners = new Set()

const ownershipChanged = () => {
  for (const listener of ownershipListeners) listener()
}

/** @returns {import('./index.mjs').ProcessIdentity[]}
 */
export function ownedProcesses() {
  const owned = new Map()
  for (const known of ownedTrees) for (const [pid, entry] of known) owned.set(pid, entry)
  return [...owned.values()]
}

/** @param {() => void} listener @returns {() => void} */
export function watchOwnedProcesses(listener) {
  ownershipListeners.add(listener)
  return () => {
    ownershipListeners.delete(listener)
  }
}

/** @param {Iterable<{pid: number, startedAt: string}>} before @param {Map<number, {startedAt: string}>} after */
const sameMembers = (before, after) => {
  let count = 0
  for (const entry of before) {
    count += 1
    if (after.get(entry.pid)?.startedAt !== entry.startedAt) return false
  }
  return count === after.size
}

const POLL_MS = 250
const DEPARTURE_LIMIT = 64

/** @param {{pid: number, startedAt: string}} entry */
const identityKey = (entry) => `${entry.pid}:${entry.startedAt}`

/**
 * @param {Map<string, number>} departures
 * @param {Iterable<import('./index.mjs').ProcessIdentity>} before
 * @param {Map<number, import('./index.mjs').ProcessIdentity>} after
 * @param {number} at
 */
const recordDepartures = (departures, before, after, at) => {
  for (const entry of before) {
    if (after.get(entry.pid)?.startedAt === entry.startedAt) continue
    departures.delete(identityKey(entry))
    departures.set(identityKey(entry), at)
  }
  while (departures.size > DEPARTURE_LIMIT) departures.delete(departures.keys().next().value ?? "")
}

/**
 * @param {number} pid
 * @param {{detached?: boolean, list?: (options?: import('./index.mjs').ListOptions) => Promise<import('./index.mjs').ProcessIdentity[]>, stop?: typeof stopProcesses, now?: () => number}} [options]
 */
export async function trackProcessTree(pid, options = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 1)
    throw new Error("Refusing to track an invalid process owner")
  const list = options.list ?? listProcessIdentities
  const stop = options.stop ?? stopProcesses
  const now = options.now ?? (() => performance.now())
  /** @type {Map<string, number>} */
  const departures = new Map()
  const { owner, known, group } = initialState(pid, await list(), options.detached ?? false)
  ownedTrees.add(known)
  if (known.size > 0) ownershipChanged()
  const release = () => {
    if (ownedTrees.delete(known) && known.size > 0) ownershipChanged()
  }
  let trackGroup = group
  let polling = Promise.resolve()
  /** @param {import('./index.mjs').ListOptions} [listOptions] */
  const capture = async (listOptions) => {
    const table = await list(listOptions)
    const live = table.filter((entry) => sameProcess(known.get(entry.pid), entry))
    const descendants = new Set(
      processTree(
        table,
        live.map((entry) => entry.pid)
      ).map((entry) => entry.pid)
    )
    const root = table.find((entry) => entry.pid === pid)
    trackGroup &&=
      (root === undefined || root.startedAt === owner?.startedAt) &&
      table.some((entry) => entry.pgid === pid && !entry.state.startsWith("Z"))
    const before = [...known.values()]
    known.clear()
    for (const entry of table) {
      if (
        !entry.state.startsWith("Z") &&
        (descendants.has(entry.pid) || (trackGroup && entry.pgid === pid))
      ) {
        known.set(entry.pid, identity(entry))
      }
    }
    recordDepartures(departures, before, known, now())
    if (ownedTrees.has(known) && !sameMembers(before, known)) ownershipChanged()
  }
  let disposed = false
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  /** @returns {void} */
  const schedule = () => {
    if (disposed) return
    if (known.size === 0 && !trackGroup) {
      release()
      return
    }
    timer = setTimeout(() => {
      polling = capture({ maxAgeMs: POLL_MS })
        .catch(() => undefined)
        .then(schedule)
    }, POLL_MS)
    timer.unref()
  }
  const stopPolling = () => {
    disposed = true
    clearTimeout(timer)
  }
  const dispose = () => {
    stopPolling()
    release()
  }
  schedule()
  /** @type {Promise<void> | undefined} */
  let stopping
  return {
    /** @param {{graceMs?: number, includeRoot?: boolean}} [stopOptions] */
    stop: (stopOptions = {}) => {
      stopping ??= (async () => {
        stopPolling()
        await polling
        await capture()
        await stop(
          [...known.values()].filter(
            (entry) => stopOptions.includeRoot !== false || entry.pid !== pid
          ),
          stopOptions
        )
        release()
      })().catch((error) => {
        stopping = undefined
        throw error
      })
      return stopping
    },
    /** @param {number} member */
    member: async (member) => {
      if (!known.has(member)) await capture()
      return known.get(member)
    },
    /** @param {import('./index.mjs').ProcessIdentity} member @param {number} withinMs */
    recentlyAlive: (member, withinMs) => {
      if (known.get(member.pid)?.startedAt === member.startedAt) return true
      const departed = departures.get(identityKey(member))
      return departed !== undefined && now() - departed <= withinMs
    },
    dispose
  }
}

/**
 * @param {{exitCode: number | null, signalCode: NodeJS.Signals | null, once: (event: "exit", listener: () => void) => unknown}} child
 * @param {{stop: () => Promise<void>}} tree
 */
export function stopTreeOnExit(child, tree) {
  const stop = () => {
    void tree.stop().catch(() => undefined)
  }
  if (child.exitCode !== null || child.signalCode !== null) stop()
  else child.once("exit", stop)
}

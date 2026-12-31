export const startedAt = "2026-12-10T09:00:00.000Z"
export const checkedAt = "2026-12-10T09:05:00.000Z"
export const checkPath = "harnesses/check-updates"

export function run(state = "idle", harnessIds = [], fields = {}) {
  return { state, harnessIds, pausing: 0, startedAt, ...fields }
}

export function ready(id = "claude-code", name = "Claude Code", fields = {}) {
  return {
    id,
    name,
    symbolName: "terminal",
    installed: true,
    authRequired: false,
    needsSignIn: false,
    canUninstall: true,
    version: "1.2.3",
    state: "ready",
    ...fields
  }
}

export function entry(key, harnesses) {
  return { key, value: { harnesses }, timestamp: { wallMs: 20, counter: 0, deviceId: key } }
}

export function catalogRow({ id, name, version }) {
  return {
    id,
    name,
    symbolName: "terminal",
    source: "registry",
    launchKind: "executable",
    enabled: true,
    settings: { global: { installed: true, enabled: true } },
    readiness: { state: "ready", version, path: "/private/bin/tool" },
    updateInfo: {
      installedVersion: version,
      latestVersion: "1.3.0",
      updateAvailable: true,
      installOrigin: "npm",
      source: "npm",
      checkedAt
    }
  }
}

export function computer(id = "local", name = "Upstairs", items = [ready()]) {
  const home = id === "this-mac"
  const state = {
    info: {
      id,
      machineId: id + "-db",
      platform: "darwin",
      kind: "local",
      version: "0.45.1",
      name,
      bindHost: "127.0.0.1"
    },
    id,
    name: () => state.info.name,
    health: { ok: true, database: "ready", version: "0.45.1", buildNumber: 7 },
    release: {
      currentVersion: "0.45.1",
      latestVersion: "0.46.0",
      currentBuildNumber: 7,
      latestBuildNumber: 11,
      channel: "stable",
      updateAvailable: true,
      checkedAt,
      migrationState: "idle"
    },
    flags: { namespace: "settings", entries: [] },
    catalog: items.map(catalogRow),
    report: { namespace: "harness-readiness", entries: [entry(id, items)] },
    run: run(),
    drain: { state: "idle" },
    reads: [],
    writes: [],
    refreshes: 0,
    refresh: () => state.refreshes++,
    async get(path) {
      state.reads.push(path)
      if (state.offline) throw new Error("No connection")
      if (path === "sync/settings" && home) return structuredClone(state.flags)
      if (path === "harnesses?include=lifecycle") return structuredClone(state.catalog)
      if (path === "updates/run") return structuredClone(state.run)
      if (path === "sync/harness-readiness") return structuredClone(state.report)
      if (path === "restart/drain") return structuredClone(state.drain)
      if (!home && path === "health") return structuredClone(state.health)
      if (!home && /^update\?channel=(stable|alpha)(&refresh=1)?$/.test(path))
        return structuredClone(state.release)
      throw new Error("Unexpected read")
    },
    async write(method, path, body, status) {
      state.writes.push({ method, path, body, status })
      if (state.offline) throw new Error("No connection")
      if (method === "POST" && path === checkPath && status === 200)
        return structuredClone(state.catalog)
      if (path !== "updates/run") throw new Error("Unexpected write")
      if (method === "DELETE" && body === undefined && status === 200) return (state.run = run())
      if (method !== "POST" || status !== 202 || state.run.state !== "idle")
        throw new Error("Invalid request")
      const { harnessIds, serverChannel } = body
      state.run = run("pausing", harnessIds, { pausing: 2, startedAt: checkedAt })
      state.drain = {
        state: "draining",
        remaining: 2,
        pausedSessionIds: [],
        startedAt: checkedAt,
        ...(harnessIds.length ? { harnessIds: harnessIds.toSorted() } : {})
      }
      const response = { run: structuredClone(state.run) }
      if (serverChannel)
        response.server = {
          accepted: true,
          targetVersion: state.release.latestVersion,
          targetBuildNumber: state.release.latestBuildNumber
        }
      return response
    },
    channel(value) {
      state.flags.entries = [{ ...entry("updateChannel", []), value }]
      state.release.channel = value
    },
    updated() {
      state.run = run()
      state.health.version = state.release.latestVersion
      state.health.buildNumber = state.release.latestBuildNumber
      state.release = {
        ...state.release,
        currentVersion: state.health.version,
        currentBuildNumber: state.health.buildNumber,
        updateAvailable: false
      }
    }
  }
  return state
}

export function upstairsUpdates(data, id, items) {
  const host = computer(id, "Upstairs", items)
  data.updates = async (method, path, body) => {
    const status = method === "POST" && path === "updates/run" ? 202 : 200
    if (host.offline) return { status: 503, value: {} }
    if (method === "GET") return { value: await host.get(path), status }
    return { value: await host.write(method, path, body, status), status }
  }
  return host
}

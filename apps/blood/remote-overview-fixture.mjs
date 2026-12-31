import { createdAt } from "./delivery-fixture.mjs"

export function exampleOverview(data) {
  const get = data.get
  const reads = []
  const writes = []
  const task = {
    id: "checks:1",
    description: "Check the garden layout",
    status: "running",
    taskType: "local_bash",
    startedAt: createdAt,
    canStop: true,
    hasOutput: true,
    toolUseId: "layout-run"
  }
  const stats = {
    sampledAt: createdAt,
    uptimeSeconds: 4200,
    cpu: { model: "Studio CPU", cores: 8, history: [{ at: createdAt, usedPercent: 34 }] },
    memory: { usedBytes: 6 * 1024 ** 3, totalBytes: 16 * 1024 ** 3 }
  }
  const context = {
    totalTokens: 21913,
    maxTokens: 200000,
    categories: [
      { name: "Input", tokens: 11630 },
      { name: "Cached input", tokens: 10283 },
      { name: "Free space", tokens: 178087 }
    ],
    mcpTools: [],
    detail: "internal-note"
  }
  const limits = {
    state: "available",
    harnessId: "codex",
    accountId: "sample-account",
    accountEmail: "example@sample.test",
    fetchedAt: createdAt,
    plan: "plus",
    windows: [{ id: "primary", label: "5-hour limit", usedPercent: 17.5, durationMinutes: 300 }]
  }
  const exec = { items: [] }
  const size = { bytes: 536870912 }
  const usage = { used: 17954, size: 200000 }
  const output = { lines: ["Checking plant spacing", "Distances checked"] }
  data.get = async (route) => {
    reads.push(route)
    if (route === "machine/stats") return stats
    const workspace = "workspaces/" + data.nav.workspaces[0]?.id
    if (route === workspace + "/size") return size
    if (route === workspace + "/exec-tasks") return exec
    const session = "sessions/" + data.session?.id
    if (route === session + "/context") return context
    if (route === session + "/usage-limits") return limits
    if (route === session + "/tasks/checks%3A1/output") return output
    if (route === workspace + "/exec-tasks/build/output") return { lines: ["Compiling UI"] }
    const page = await get(route)
    if (route === session && page.items?.length) {
      page.usage = usage
      page.backgroundTasks = [task]
    }
    return page
  }
  data.stopTask = (route, body) => {
    writes.push({ route, body })
    if (route === "sessions/" + data.session.id + "/tasks/checks%3A1/stop") {
      task.status = "stopped"
      task.canStop = false
      return 204
    }
    if (route === "workspaces/" + data.nav.workspaces[0].id + "/exec-tasks/build/stop") {
      exec.items = []
      return 204
    }
    return 404
  }
  return { task, stats, exec, size, usage, context, limits, output, reads, writes }
}

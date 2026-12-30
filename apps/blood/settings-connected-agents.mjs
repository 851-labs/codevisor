import { isDeepStrictEqual } from "node:util"

import { connectedAgentsEnabled } from "./settings-developer.mjs"

const endpoint = "https://cloud.codevisor.dev/mcp"
const pageSize = 25
const title = "Connected Agents"

function ensure(condition) {
  if (!condition) throw new Error("Couldn’t verify the connected agents.")
}

function listedAgent(app) {
  const { clientId, name, connectedAt } = app
  for (const value of [clientId, name]) {
    ensure(typeof value === "string" && value && value.trim() === value && value.isWellFormed())
    ensure(!/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value))
  }
  ensure(name.length <= 512 && clientId.length <= 2048)
  if (connectedAt !== undefined) {
    ensure(typeof connectedAt === "string" && connectedAt.length === 24)
    ensure(new Date(connectedAt).toISOString() === connectedAt)
  }
  return { clientId, name, connectedAt: connectedAt ?? "" }
}

function validate(result, userId) {
  ensure(result?.userId === userId && Array.isArray(result.apps) && result.apps.length <= 4096)
  ensure(result.mcpUrl === undefined || result.mcpUrl === endpoint)
  const apps = result.apps.map(listedAgent)
  ensure(new Set(apps.map((agent) => agent.clientId)).size === apps.length)
  return { apps, mcpUrl: result.mcpUrl }
}

function when(iso) {
  if (!iso) return ""
  const date = new Date(iso)
  return "Connected " + date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
}

export async function agentAccess(get, native, userId) {
  if (!userId || !(await connectedAgentsEnabled(get).catch(() => false))) return undefined

  async function listing() {
    ensure(await connectedAgentsEnabled(get))
    return validate(await native("connectedAgents", { userId }), userId)
  }

  return function entry(back) {
    function error(note) {
      return { title, back, note, actions: [{ title: "Refresh", run: () => load(0) }] }
    }

    async function disconnect(selected, offset) {
      let sent = false
      try {
        const current = await listing()
        const match = current.apps.find((app) => app.clientId === selected.clientId)
        ensure(isDeepStrictEqual(match, selected))
        sent = true
        const receipt = await native("disconnectAgent", { userId, ...selected })
        ensure(receipt?.ok === true && receipt.userId === userId)
        const next = await listing()
        ensure(!next.apps.some((app) => app.clientId === selected.clientId))
        return view(next, offset, selected.name + " disconnected.")
      } catch {
        return error(
          sent
            ? "Couldn’t confirm disconnection. Refresh to check which agents still have access."
            : "The connection changed. Refresh to review your agents again."
        )
      }
    }

    function row(agent, offset) {
      const detail = when(agent.connectedAt)
      const target = detail ? agent.name + " (" + detail + ")" : agent.name
      return {
        title: agent.name,
        detail,
        actions: [
          {
            title: "Disconnect…",
            destructive: true,
            confirm:
              "Disconnect " +
              target +
              "? It will lose access to your machines immediately. You’ll need to authorize it again to reconnect.",
            change: () => disconnect(agent, offset)
          }
        ]
      }
    }

    function view(data, start, note = "") {
      const { apps, mcpUrl } = data
      const offset = Math.min(
        start,
        Math.max(0, Math.floor((apps.length - 1) / pageSize) * pageSize)
      )
      const end = Math.min(offset + pageSize, apps.length)
      const groups = []
      if (mcpUrl)
        groups.push({
          rows: [{ title: "MCP URL", detail: mcpUrl, copyMcp: true }],
          note: "Add this URL to Claude, ChatGPT or another MCP client."
        })
      const rows = apps.slice(offset, end).map((app) => row(app, offset))
      groups.push({
        title:
          apps.length > pageSize
            ? "Agents " + (offset + 1) + "–" + end + " of " + apps.length
            : "Agents",
        rows: rows.length ? rows : [{ title: "No agents are connected." }],
        note: "Agents you authorize can use your machines until you disconnect them."
      })
      const actions = []
      if (offset) actions.push({ title: "Previous", run: () => view(data, offset - pageSize) })
      if (end < apps.length) actions.push({ title: "Next", run: () => view(data, end) })
      actions.push({ title: "Refresh", run: () => load(offset) })
      return { title, back, groups, actions, note }
    }

    async function load(offset) {
      try {
        return view(await listing(), offset)
      } catch {
        return error("Couldn’t load connected agents. Check your account and try again.")
      }
    }

    return {
      title,
      rows: [
        {
          title,
          detail: "Copy the MCP URL or manage access to your machines.",
          actions: [{ title: "Manage Agents…", run: () => load(0) }]
        }
      ]
    }
  }
}

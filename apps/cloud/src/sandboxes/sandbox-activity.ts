import { field, type SandboxReach } from "./sandbox-reach.js"

const RUNNING_TURN_STATES: ReadonlySet<unknown> = new Set(["working", "waitingForUser"])

export const activityOf = async (reach: SandboxReach, now: number) => {
  const listed = await reach.invoke("codevisor.agents.list", {}).catch(() => undefined)
  const items = field(listed, "items")
  const agents = Array.isArray(items) ? items : []
  if (agents.some((agent: unknown) => RUNNING_TURN_STATES.has(field(agent, "state"))))
    return { lastActive: now, lastChat: 0 }
  const commands = await reach.invoke("codevisor.shell.activity", {}).catch(() => undefined)
  const running = field(commands, "running")
  if (typeof running === "number" && running > 0) return { lastActive: now, lastChat: 0 }
  const commandsAt = field(commands, "lastActiveAt")
  const lastChat = Math.max(
    0,
    ...agents.map((agent: unknown) => {
      const updatedAt = field(agent, "updatedAt")
      return timeOf(typeof updatedAt === "string" ? updatedAt : undefined)
    })
  )
  return {
    lastChat,
    lastActive: Math.max(lastChat, timeOf(typeof commandsAt === "string" ? commandsAt : undefined))
  }
}

export const timeOf = (iso: string | undefined): number => {
  const time = iso === undefined ? Number.NaN : Date.parse(iso)
  return Number.isNaN(time) ? 0 : time
}

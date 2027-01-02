import { field, type SandboxReach } from "./sandbox-reach.js"

const RUNNING_TURN_STATES: ReadonlySet<unknown> = new Set(["working", "waitingForUser"])

export interface SandboxActivity {
  readonly lastActive: number
  readonly lastChat: number
  readonly isSettled: boolean
}

export const runnerActivityOf = async (
  reach: Pick<SandboxReach, "backgroundWork">,
  asked: Promise<Pick<SandboxActivity, "lastActive" | "lastChat"> & { readonly live: boolean }>,
  { now, isDue }: { readonly now: number; readonly isDue: (lastActive: number) => boolean }
): Promise<Pick<SandboxActivity, "lastActive" | "lastChat">> => {
  const chats = await asked
  if (chats.live || !isDue(chats.lastActive)) return chats
  const work = await reach.backgroundWork?.().catch(() => undefined)
  return {
    lastChat: chats.lastChat,
    lastActive: Math.max(chats.lastActive, timeBefore(now, field(work, "lastWorkedAt")))
  }
}

export const activityOf = async (reach: SandboxReach, now: number): Promise<SandboxActivity> => {
  const listed = await reach.invoke("codevisor.agents.list", {}).catch(() => undefined)
  const items = field(listed, "items")
  const agents = Array.isArray(items) ? items : []
  if (agents.some((agent: unknown) => RUNNING_TURN_STATES.has(field(agent, "state"))))
    return { lastActive: now, lastChat: 0, isSettled: false }
  const commands = await reach.invoke("codevisor.shell.activity", {}).catch(() => undefined)
  const running = field(commands, "running")
  const isRunning = typeof running === "number" && running > 0
  const workedAt = field(commands, "lastWorkedAt")
  if (isRunning && workedAt === undefined) return { lastActive: now, lastChat: 0, isSettled: false }
  const commandsAt = [field(commands, "lastActiveAt"), workedAt]
  const lastChat = Math.max(
    0,
    ...agents.map((agent: unknown) => {
      const updatedAt = field(agent, "updatedAt")
      return timeOf(typeof updatedAt === "string" ? updatedAt : undefined)
    })
  )
  return {
    lastChat,
    isSettled: Array.isArray(items) && typeof running === "number" && !isRunning,
    lastActive: Math.max(lastChat, ...commandsAt.map((at) => timeBefore(now, at)))
  }
}

const timeBefore = (now: number, at: unknown): number =>
  Math.min(now, timeOf(typeof at === "string" ? at : undefined))

export const timeOf = (iso: string | undefined): number => {
  const time = iso === undefined ? Number.NaN : Date.parse(iso)
  return Number.isNaN(time) ? 0 : time
}

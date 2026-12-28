import type { SessionSummary } from "@codevisor/api"
import type { CloudQueries } from "@codevisor/cloud-db"
import { runnerWorkspace, sandboxRecord } from "@codevisor/cloud-db/schema"
import { and, eq } from "drizzle-orm"
import { z } from "zod"

import { SandboxFailure } from "../sandboxes/errors.js"
import { CLOUD_CREATOR } from "../sandboxes/manager.js"
import { parseStoredSandbox } from "../sandboxes/records.js"
import { loadSession, type LoadedSession, type SessionAccess } from "./machine-session.js"
import { assignedForkSource } from "./runner-fork-assignment.js"

export const runnerHarness = z.enum(["claude-code", "codex"])
export type RunnerHarness = z.infer<typeof runnerHarness>

interface Checkout {
  readonly rootCwd: string
  readonly cwd: string
  readonly worktreeName?: string
  readonly worktreeOwnerId?: string
}

export interface AssignedSession extends LoadedSession {
  readonly workspaceId: string
  readonly harnessId: RunnerHarness
  readonly checkout: Checkout
}

export const assignedSession = async (
  tx: CloudQueries,
  access: SessionAccess
): Promise<AssignedSession> => {
  const loaded = await loadSession(tx, access, "share")
  const workspaceId = await runningWorkspace(tx, loaded)
  const harnessId = assignedHarness(loaded)
  const checkout = await sessionCheckout(tx, access, loaded, new Set())
  return { ...loaded, workspaceId, harnessId, checkout }
}

export const directChild = (parent: LoadedSession, session: SessionSummary) =>
  session.createdBy === "agent" &&
  session.createdByAgentId === parent.chat.chatId &&
  session.projectId === parent.session.projectId &&
  session.workspaceId === parent.chat.workspaceId &&
  !!session.harnessAccountId &&
  runnerHarness.safeParse(session.harnessId).success

export const assignedChild = (parent: AssignedSession, child: LoadedSession) =>
  linkedChild(parent, child) && childCheckout(parent.checkout, child) !== undefined

export const agentCheckout = (
  parent: Checkout,
  id: string,
  checkout: "shared" | "worktree"
): Checkout => {
  if (checkout === "shared") return parent
  return {
    rootCwd: parent.rootCwd,
    cwd: parent.rootCwd + "-worktrees/" + id,
    worktreeName: branchFor(id),
    worktreeOwnerId: id
  }
}

export const checkoutKind = (session: SessionSummary) =>
  session.worktreeName === branchFor(session.id) ? "worktree" : "shared"

const branchFor = (id: string) => "codevisor/agent-" + id

const unassigned = () => new SandboxFailure(403, "This chat isn't assigned to a running sandbox")

const runningWorkspace = async (tx: CloudQueries, { chat, session }: LoadedSession) => {
  const { userId, workspaceId, deviceId } = chat
  if (!workspaceId) throw unassigned()

  const [placement] = await tx
    .select({ id: sandboxRecord.id, record: sandboxRecord.record })
    .from(runnerWorkspace)
    .innerJoin(
      sandboxRecord,
      and(eq(sandboxRecord.userId, userId), eq(sandboxRecord.id, runnerWorkspace.sandboxId))
    )
    .where(and(eq(runnerWorkspace.userId, userId), eq(runnerWorkspace.id, workspaceId)))
    .for("share")
  if (!placement) throw unassigned()

  const sandbox = parseStoredSandbox(placement.record)
  const running =
    sandbox.runner &&
    sandbox.id === placement.id &&
    sandbox.deviceId === deviceId &&
    sandbox.workspaceId === workspaceId &&
    sandbox.createdOn === CLOUD_CREATOR &&
    sandbox.state === "ready" &&
    !sandbox.cancelled &&
    (sandbox.remoteProjectId ?? sandbox.runner.projectId).toLowerCase() ===
      session.projectId.toLowerCase()
  if (!running) throw unassigned()
  return workspaceId
}

const matchingSession = ({ chat, session, runnerStart }: LoadedSession) =>
  chat.chatId === session.id &&
  chat.harnessId === session.harnessId &&
  runnerStart.harnessId === session.harnessId

const linkedChild = (parent: LoadedSession, child: LoadedSession) =>
  child.chat.workspaceId === parent.chat.workspaceId &&
  matchingSession(child) &&
  directChild(parent, child.session)

const childCheckout = (base: Checkout, { session, runnerStart }: LoadedSession) => {
  const checkout = agentCheckout(base, session.id, checkoutKind(session))
  if (runnerStart.cwd !== checkout.cwd) return undefined
  if (session.worktreeName !== checkout.worktreeName) return undefined
  return checkout
}

const assignedHarness = (loaded: LoadedSession) => {
  const harness = runnerHarness.safeParse(loaded.session.harnessId)
  if (!harness.success || !matchingSession(loaded)) throw unassigned()
  return harness.data
}

const sessionCheckout = async (
  tx: CloudQueries,
  access: SessionAccess,
  child: LoadedSession,
  seen: Set<string>
): Promise<Checkout> => {
  const source = await assignedForkSource(tx, access, child, seen)
  if (source) return sessionCheckout(tx, access, source, seen)
  const { session, runnerStart } = child
  const chatId = session.createdByAgentId
  if (!chatId) {
    if (session.createdBy === "agent" || session.harnessId !== "codex") throw unassigned()
    return { rootCwd: runnerStart.cwd, cwd: runnerStart.cwd }
  }

  seen.add(child.chat.chatId)
  if (seen.has(chatId)) throw unassigned()
  const parent = await loadSession(tx, { ...access, chatId }, "share")
  if (!linkedChild(parent, child)) throw unassigned()
  assignedHarness(parent)

  const base = await sessionCheckout(tx, access, parent, seen)
  const checkout = childCheckout(base, child)
  if (!checkout) throw unassigned()
  return checkout
}

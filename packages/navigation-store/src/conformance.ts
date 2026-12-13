import { Effect, Cause, Exit } from "effect"

import {
  conformanceProjects,
  conformanceSteps,
  sessionIds,
  type ConformanceStore
} from "./conformance-steps.js"
import { NavigationRefusal } from "./navigation-requests.js"
import { navigation, type NavigationPlatform } from "./navigation.js"

export { conformanceProjects, type ConformanceStore } from "./conformance-steps.js"

export const conformanceServerId = "machine-a"

const uuid = (prefix: string, count: number) =>
  `${prefix}-0000-4000-8000-${count.toString(16).padStart(12, "0")}`

export const conformancePlatform = (): NavigationPlatform => {
  let ids = 0
  let tick = 0
  const projects = new Set<string>(Object.values(conformanceProjects))
  return {
    serverId: conformanceServerId,
    canonicalId: (id) => id.toLowerCase(),
    newId: () => uuid("c0000000", ++ids),
    now: () => new Date(Date.UTC(2026, 5, 1, 0, 0, ++tick)).toISOString(),
    clock: () => Date.UTC(2026, 5, 1) + ++tick * 1000,
    worktreeNameAt: (_projectId, path) =>
      path.includes("/worktrees/") ? path.split("/").at(-1) : undefined,
    projectExists: (projectId) => Effect.succeed(projects.has(projectId.toLowerCase())),
    afterWorkspaceArchive: () => Effect.void
  }
}

const dump = <A>(effect: Effect.Effect<A>): A => Effect.runSync(effect)

const outcomeOf = (exit: Exit.Exit<unknown>): unknown => {
  if (Exit.isSuccess(exit)) return { value: exit.value ?? null }
  const cause = Cause.squash(exit.cause)
  if (cause instanceof NavigationRefusal) return { refused: cause.status, message: cause.message }
  return { failed: cause instanceof Error ? cause.message : String(cause) }
}

export interface ConformanceLog {
  readonly steps: ReadonlyArray<{ readonly step: string; readonly outcome: unknown }>
  readonly workspaces: ReadonlyArray<unknown>
  readonly panes: ReadonlyArray<unknown>
  readonly checkouts: ReadonlyArray<unknown>
  readonly sessions: ReadonlyArray<unknown>
}

export const runNavigationConformance = (
  store: ConformanceStore,
  inTransaction: <A>(effect: Effect.Effect<A>) => Exit.Exit<A> = Effect.runSyncExit
): ConformanceLog => {
  const nav = navigation(store.rows, conformancePlatform())
  const log = conformanceSteps.map(([step, apply]) => ({
    step,
    outcome: outcomeOf(inTransaction(apply(nav, store)))
  }))
  return {
    steps: log,
    workspaces: dump(nav.rows.workspaces),
    panes: dump(nav.rows.panes),
    checkouts: dump(nav.rows.checkouts).filter((row) =>
      Object.values<string>(conformanceProjects).includes(row.project_id)
    ),
    sessions: Object.values(sessionIds).map((id) => dump(nav.rows.session(id)) ?? null)
  }
}

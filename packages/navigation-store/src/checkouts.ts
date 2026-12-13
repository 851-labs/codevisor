import { Effect } from "effect"

import type { NavigationRows } from "./navigation-rows.js"

export interface CheckoutPlace {
  readonly serverId: string
  readonly projectId: string
  readonly path: string
  readonly worktreeName?: string | undefined
}

export interface CheckoutNaming {
  readonly newId: () => string
  readonly now: () => string
  readonly canonicalId: (id: string) => string
  readonly worktreeNameAt: (projectId: string, path: string) => string | undefined
}

export const ensureCheckout = (
  rows: NavigationRows,
  naming: CheckoutNaming,
  place: CheckoutPlace
) =>
  Effect.gen(function* () {
    const existing = yield* rows.checkoutAt(place.serverId, place.path)
    if (existing !== undefined) return existing.id
    const id = naming.newId()
    const worktreeName = place.worktreeName ?? naming.worktreeNameAt(place.projectId, place.path)
    const projectId = naming.canonicalId(place.projectId)
    let worktreeId: string | null = null
    if (worktreeName !== undefined) {
      worktreeId = yield* rows.worktreeId(projectId, place.serverId, worktreeName)
    }
    yield* rows.insertCheckout({
      id,
      server_id: place.serverId,
      project_id: projectId,
      worktree_id: worktreeId,
      worktree_name: worktreeName ?? null,
      path: place.path,
      created_at: naming.now()
    })
    return id
  })

export const sessionCheckoutId = (rows: NavigationRows, sessionId: string) =>
  Effect.map(rows.session(sessionId), (session) => session?.checkout_id ?? null)

export const paneCheckoutId = (
  rows: NavigationRows,
  canonicalId: (id: string) => string,
  workspaceId: string,
  resourceKind: string | null | undefined,
  resourceId: string | null,
  requested: string | null | undefined
) =>
  Effect.gen(function* () {
    if (resourceKind === "session" && resourceId !== null) {
      return yield* sessionCheckoutId(rows, resourceId)
    }
    if (requested != null) return canonicalId(requested)
    return (yield* rows.workspace(workspaceId))?.default_checkout_id ?? null
  })

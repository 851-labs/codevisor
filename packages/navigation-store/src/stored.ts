import { Effect } from "effect"

import type { NavigationRows, StoredPane, StoredWorkspace } from "./navigation-rows.js"

export const changeWorkspace = (
  rows: NavigationRows,
  id: string,
  change: Partial<StoredWorkspace>
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const stored = yield* rows.storedWorkspace(id)
    if (stored === undefined) return false
    yield* rows.putWorkspace({ ...stored, ...change })
    return true
  })

export const storedPaneOf = (pane: {
  readonly id: string
  readonly workspace_id: string
  readonly provider_id: string
  readonly pane_type: string
  readonly title: string
  readonly resource_kind: string | null
  readonly resource_id: string | null
  readonly resource_server_id?: string | null
  readonly checkout_id?: string | null
  readonly metadata: string | null
  readonly live_title: string | null
  readonly terminal_activity: StoredPane["terminal_activity"]
  readonly revision: number
  readonly position: string
  readonly created_at: string
  readonly updated_at: string | null
}): StoredPane => ({
  id: pane.id,
  workspace_id: pane.workspace_id,
  provider_id: pane.provider_id,
  pane_type: pane.pane_type,
  title: pane.title,
  resource_kind: pane.resource_kind,
  resource_id: pane.resource_id,
  resource_server_id: pane.resource_server_id ?? null,
  checkout_id: pane.checkout_id ?? null,
  metadata: pane.metadata,
  live_title: pane.live_title,
  terminal_activity: pane.terminal_activity,
  revision: pane.revision,
  position: pane.position,
  created_at: pane.created_at,
  updated_at: pane.updated_at
})

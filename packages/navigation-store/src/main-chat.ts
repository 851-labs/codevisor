import { Effect } from "effect"

import type { NavigationRows, SessionPlaceRow, WorkspaceRow } from "./navigation-rows.js"
import { compareBy } from "./order.js"
import { changeWorkspace } from "./stored.js"

type Rule =
  | "nameFollowsMainChat"
  | "mainChatFollowsRename"
  | "nameStaysWithMainChat"
  | "mainChatChanged"

export const isTitled = (title: string): boolean =>
  title !== "" && title !== "New Chat" && title !== "New Session"

const drifted = (workspace: WorkspaceRow, main: SessionPlaceRow): boolean =>
  workspace.name !== main.title || workspace.has_custom_name !== main.title_is_user_set

const sessionAge = compareBy<SessionPlaceRow>(
  (session) => (session.origin === "codevisor" ? "0" : "1"),
  (session) => session.created_at,
  (session) => session.id
)

const oldestSession = (sessions: ReadonlyArray<SessionPlaceRow>): SessionPlaceRow | undefined =>
  sessions.toSorted(sessionAge)[0]

export interface MainChatRules {
  readonly sessionAdded: (session: SessionPlaceRow) => Effect.Effect<void>
  readonly sessionMoved: (
    sessionId: string,
    from: string | null,
    to: string | null
  ) => Effect.Effect<void>
  readonly sessionRemoved: (sessionId: string, workspaceId: string | null) => Effect.Effect<void>
  readonly sessionRetitled: (sessionId: string) => Effect.Effect<void>
  readonly workspaceRenamed: (workspaceId: string) => Effect.Effect<void>
  readonly mainSessionChanged: (workspaceId: string) => Effect.Effect<void>
}

export const mainChatRules = (rows: NavigationRows, now: () => string): MainChatRules => {
  const running = new Set<Rule>()

  const guarded = (rule: Rule, body: Effect.Effect<void>): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (running.has(rule)) return Effect.void
      running.add(rule)
      return Effect.ensuring(
        body,
        Effect.sync(() => running.delete(rule))
      )
    })

  const setName = (workspaceId: string, name: string, hasCustomName: number) =>
    Effect.gen(function* () {
      yield* changeWorkspace(rows, workspaceId, {
        name,
        has_custom_name: hasCustomName,
        updated_at: now()
      })
      yield* workspaceRenamed(workspaceId)
    })

  const setTitle = (sessionId: string, title: string, userSet: number) =>
    Effect.gen(function* () {
      const before = yield* rows.session(sessionId)
      yield* rows.changeSession(sessionId, { title, title_is_user_set: userSet })
      if (before?.title === title && before.title_is_user_set === userSet) return
      yield* sessionRetitled(sessionId)
    })

  const mirrorMainChat = (workspace: WorkspaceRow) =>
    Effect.gen(function* () {
      if (workspace.main_session_id == null) return
      const main = yield* rows.session(workspace.main_session_id)
      if (main === undefined || !isTitled(main.title) || !drifted(workspace, main)) return
      yield* setName(workspace.id, main.title, main.title_is_user_set)
    })

  const sessionRetitled = (sessionId: string): Effect.Effect<void> =>
    guarded(
      "nameFollowsMainChat",
      Effect.gen(function* () {
        const session = yield* rows.session(sessionId)
        if (session === undefined || !isTitled(session.title)) return
        for (const workspace of yield* rows.workspaces) {
          if (workspace.main_session_id !== sessionId) continue
          if (
            workspace.name === session.title &&
            workspace.has_custom_name === session.title_is_user_set
          ) {
            continue
          }
          yield* setName(workspace.id, session.title, session.title_is_user_set)
        }
      })
    )

  const workspaceRenamed = (workspaceId: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* guarded(
        "mainChatFollowsRename",
        Effect.gen(function* () {
          const workspace = yield* rows.workspace(workspaceId)
          if (workspace?.has_custom_name !== 1 || workspace.main_session_id == null) return
          const main = yield* rows.session(workspace.main_session_id)
          if (main === undefined) return
          if (main.title === workspace.name && main.title_is_user_set !== 0) return
          yield* setTitle(main.id, workspace.name, 1)
        })
      )
      yield* guarded(
        "nameStaysWithMainChat",
        Effect.gen(function* () {
          const workspace = yield* rows.workspace(workspaceId)
          if (workspace?.has_custom_name !== 0 || workspace.main_session_id == null) return
          yield* mirrorMainChat(workspace)
        })
      )
    })

  const mainSessionChanged = (workspaceId: string): Effect.Effect<void> =>
    guarded(
      "mainChatChanged",
      Effect.gen(function* () {
        const workspace = yield* rows.workspace(workspaceId)
        if (workspace?.main_session_id == null) return
        const main = yield* rows.session(workspace.main_session_id)
        if (main !== undefined && main.title_is_user_set === 0 && workspace.has_custom_name === 1) {
          yield* setTitle(main.id, workspace.name, 1)
        }
        const current = yield* rows.workspace(workspaceId)
        if (current !== undefined) yield* mirrorMainChat(current)
      })
    )

  const pickMain = (workspaceId: string, sessionId: string) =>
    Effect.gen(function* () {
      const workspace = yield* rows.workspace(workspaceId)
      if (workspace === undefined || workspace.main_session_id != null) return
      yield* changeWorkspace(rows, workspaceId, { main_session_id: sessionId })
      yield* mainSessionChanged(workspaceId)
    })

  const replaceMain = (workspaceId: string, leaving: string) =>
    Effect.gen(function* () {
      const workspace = yield* rows.workspace(workspaceId)
      if (workspace?.main_session_id !== leaving) return
      const next = oldestSession(yield* rows.sessionsIn(workspaceId))
      yield* changeWorkspace(rows, workspaceId, { main_session_id: next?.id ?? null })
      if (next !== undefined) yield* mainSessionChanged(workspaceId)
    })

  return {
    sessionAdded: (session) =>
      session.workspace_id === null ? Effect.void : pickMain(session.workspace_id, session.id),
    sessionMoved: (sessionId, from, to) =>
      Effect.gen(function* () {
        if (from === to) return
        if (to !== null) yield* pickMain(to, sessionId)
        if (from !== null) yield* replaceMain(from, sessionId)
      }),
    sessionRemoved: (sessionId, workspaceId) =>
      workspaceId === null ? Effect.void : replaceMain(workspaceId, sessionId),
    sessionRetitled,
    workspaceRenamed,
    mainSessionChanged
  }
}

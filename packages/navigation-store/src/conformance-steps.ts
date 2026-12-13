import { Effect } from "effect"

import {
  archiveForRemoval,
  checkPanePromotion,
  closePane,
  ensureWorkspace,
  patchPane,
  patchWorkspace,
  promotePane,
  putPane,
  putWorkspace,
  removeArchivedWorkspace,
  reorderPanes
} from "./navigation-requests.js"
import type { NavigationRows, SessionPlaceRow } from "./navigation-rows.js"
import type { Navigation } from "./navigation.js"

export const conformanceProjects = {
  app: "a0000000-0000-4000-8000-000000000001",
  site: "a0000000-0000-4000-8000-000000000002"
} as const

export interface ConformanceStore {
  readonly rows: NavigationRows
  readonly insertSession: (session: SessionPlaceRow) => Effect.Effect<void>
  readonly deleteSession: (sessionId: string) => Effect.Effect<void>
}

const workspaceIds = {
  home: "b0000000-0000-4000-8000-000000000001",
  side: "b0000000-0000-4000-8000-000000000002",
  fresh: "b0000000-0000-4000-8000-000000000003",
  placed: "b0000000-0000-4000-8000-000000000004"
} as const

const paneIds = {
  chat: "d0000000-0000-4000-8000-000000000001",
  terminal: "d0000000-0000-4000-8000-000000000002",
  stolen: "d0000000-0000-4000-8000-000000000003",
  promoted: "d0000000-0000-4000-8000-000000000004",
  web: "d0000000-0000-4000-8000-000000000005",
  missing: "d0000000-0000-4000-8000-000000000009"
} as const

export const sessionIds = {
  main: "e0000000-0000-4000-8000-000000000001",
  side: "e0000000-0000-4000-8000-000000000002",
  imported: "e0000000-0000-4000-8000-000000000003",
  placed: "e0000000-0000-4000-8000-000000000004",
  untitled: "e0000000-0000-4000-8000-000000000005",
  missing: "e0000000-0000-4000-8000-000000000009"
} as const

const session = (
  id: string,
  workspaceId: string | null,
  createdAt: string,
  title = "New Chat",
  origin = "codevisor"
): SessionPlaceRow => ({
  id,
  project_id: conformanceProjects.app,
  workspace_id: workspaceId,
  title,
  title_is_user_set: 0,
  origin,
  is_archived: 0,
  archived_at: null,
  created_at: createdAt,
  checkout_id: null
})

export type Step = readonly [
  string,
  (nav: Navigation, store: ConformanceStore) => Effect.Effect<unknown>
]

const retitle = (nav: Navigation, sessionId: string, title: string, userSet: boolean) =>
  Effect.andThen(
    nav.rows.changeSession(sessionId, { title, title_is_user_set: userSet ? 1 : 0 }),
    nav.mainChat.sessionRetitled(sessionId)
  )

const addSession = (nav: Navigation, store: ConformanceStore, row: SessionPlaceRow) =>
  Effect.andThen(store.insertSession(row), nav.sessionAdded(row))

const chatPane = (sessionId: string, title: string) => ({
  providerId: "codevisor",
  paneType: "chat",
  title,
  resourceKind: "session",
  resourceId: sessionId
})

export const conformanceSteps: ReadonlyArray<Step> = [
  [
    "create home",
    (nav) =>
      putWorkspace(nav, workspaceIds.home, {
        projectId: conformanceProjects.app,
        name: "quesadilla-5480",
        hasCustomName: false,
        rootDirectory: "/code/app"
      })
  ],
  [
    "create side on top",
    (nav) =>
      putWorkspace(nav, workspaceIds.side, {
        projectId: conformanceProjects.app,
        name: "crispy-red-velvet-cake-3206",
        hasCustomName: false,
        rootDirectory: "/code/app/worktrees/crispy"
      })
  ],
  [
    "main chat joins home",
    (nav, store) =>
      addSession(nav, store, session(sessionIds.main, workspaceIds.home, "2026-06-01T00:00:01Z"))
  ],
  ["main chat gets a title", (nav) => retitle(nav, sessionIds.main, "Fix the login bug", false)],
  [
    "side chat joins home",
    (nav, store) =>
      addSession(
        nav,
        store,
        session(sessionIds.side, workspaceIds.home, "2026-06-01T00:00:02Z", "Side question")
      )
  ],
  [
    "imported chat joins home",
    (nav, store) =>
      addSession(
        nav,
        store,
        session(
          sessionIds.imported,
          workspaceIds.home,
          "2026-05-01T00:00:00Z",
          "Imported",
          "imported"
        )
      )
  ],
  [
    "chat pane",
    (nav) => putPane(nav, workspaceIds.home, paneIds.chat, chatPane(sessionIds.main, "Main"))
  ],
  [
    "terminal pane",
    (nav) =>
      putPane(nav, workspaceIds.home, paneIds.terminal, {
        providerId: "codevisor",
        paneType: "terminal",
        title: "Terminal",
        resourceKind: "terminal",
        resourceId: "terminal-1"
      })
  ],
  [
    "same chat pane again",
    (nav) => putPane(nav, workspaceIds.home, paneIds.chat, chatPane(sessionIds.main, "Main"))
  ],
  [
    "another pane takes the side chat",
    (nav) => putPane(nav, workspaceIds.home, paneIds.stolen, chatPane(sessionIds.side, "Side"))
  ],
  [
    "the side chat's pane moves to side",
    (nav) => putPane(nav, workspaceIds.side, paneIds.promoted, chatPane(sessionIds.side, "Moved"))
  ],
  [
    "pane id that is not a uuid",
    (nav) => putPane(nav, workspaceIds.home, "pane-1", chatPane(sessionIds.main, "Main"))
  ],
  [
    "pane body names another id",
    (nav) =>
      putPane(nav, workspaceIds.home, paneIds.chat, {
        ...chatPane(sessionIds.main, "Main"),
        id: paneIds.terminal
      })
  ],
  [
    "pane in a missing workspace",
    (nav) => putPane(nav, workspaceIds.fresh, paneIds.chat, chatPane(sessionIds.main, "Main"))
  ],
  [
    "rename the terminal",
    (nav) => patchPane(nav, workspaceIds.home, paneIds.terminal, { title: "Server" })
  ],
  [
    "rename a missing pane",
    (nav) => patchPane(nav, workspaceIds.side, paneIds.terminal, { title: "Nope" })
  ],
  ["reorder home", (nav) => reorderPanes(nav, workspaceIds.home, [paneIds.terminal, paneIds.chat])],
  ["reorder a missing workspace", (nav) => reorderPanes(nav, workspaceIds.fresh, [])],
  [
    "promotion to another project",
    (nav) => checkPanePromotion(nav, workspaceIds.home, paneIds.terminal, conformanceProjects.site)
  ],
  [
    "promote the terminal",
    (nav) =>
      Effect.andThen(
        checkPanePromotion(nav, workspaceIds.home, paneIds.terminal, conformanceProjects.app),
        promotePane(
          nav,
          workspaceIds.home,
          paneIds.terminal,
          { id: sessionIds.side, title: "" },
          undefined
        )
      )
  ],
  [
    "hand rename home",
    (nav) => patchWorkspace(nav, workspaceIds.home, { name: "macro", hasCustomName: true })
  ],
  ["harness retitles the main chat", (nav) => nav.harnessTitle(sessionIds.main, "Ignored")],
  [
    "back to automatic",
    (nav) => patchWorkspace(nav, workspaceIds.home, { name: "macro", hasCustomName: false })
  ],
  [
    "move side to the top",
    (nav) =>
      Effect.flatMap(nav.rows.workspaces, (rows) =>
        patchWorkspace(nav, workspaceIds.side, {
          sidebarOrder: { position: `0${rows[0]!.sidebar_position}`, expectedRevision: 1 }
        })
      )
  ],
  ["archive side", (nav) => patchWorkspace(nav, workspaceIds.side, { isArchived: true })],
  ["restore side", (nav) => patchWorkspace(nav, workspaceIds.side, { isArchived: false })],
  [
    "body names another workspace",
    (nav) =>
      putWorkspace(nav, workspaceIds.home, {
        id: workspaceIds.side,
        projectId: conformanceProjects.app,
        name: "x",
        hasCustomName: false
      })
  ],
  [
    "move the side chat to side",
    (nav) => nav.setSessionWorkspace(sessionIds.side, workspaceIds.side)
  ],
  ["label home", (nav) => patchWorkspace(nav, workspaceIds.home, { labels: { team: "core" } })],
  [
    "archive side with its chat",
    (nav) => patchWorkspace(nav, workspaceIds.side, { isArchived: true })
  ],
  [
    "restore side with its chat",
    (nav) => patchWorkspace(nav, workspaceIds.side, { isArchived: false })
  ],
  [
    "upsert home archived",
    (nav) =>
      putWorkspace(nav, workspaceIds.home, {
        projectId: conformanceProjects.app,
        name: "macro",
        hasCustomName: true,
        isArchived: true
      })
  ],
  [
    "upsert home restored",
    (nav) =>
      putWorkspace(nav, workspaceIds.home, {
        projectId: conformanceProjects.app,
        name: "macro",
        hasCustomName: true,
        isArchived: false,
        labels: {}
      })
  ],
  [
    "upsert in a missing project",
    (nav) =>
      putWorkspace(nav, workspaceIds.fresh, {
        projectId: "a0000000-0000-4000-8000-000000000009",
        name: "x",
        hasCustomName: false
      })
  ],
  ["patch a missing workspace", (nav) => patchWorkspace(nav, "missing", { name: "x" })],
  [
    "pane with a kind and no id",
    (nav) =>
      putPane(nav, workspaceIds.home, paneIds.web, {
        providerId: "codevisor",
        paneType: "browser",
        title: "Docs",
        resourceKind: "url"
      })
  ],
  [
    "web pane",
    (nav) =>
      putPane(nav, workspaceIds.home, paneIds.web, {
        providerId: "codevisor",
        paneType: "browser",
        title: "Docs",
        resourceKind: "url",
        resourceId: "https://example.com",
        resourceServerId: "machine-b",
        metadata: "{}",
        createdAt: "2026-06-01T00:00:00.000Z"
      })
  ],
  [
    "pane id from another workspace",
    (nav) =>
      putPane(nav, workspaceIds.side, paneIds.web, {
        providerId: "codevisor",
        paneType: "browser",
        title: "Docs"
      })
  ],
  [
    "web pane cleared",
    (nav) =>
      patchPane(nav, workspaceIds.home, paneIds.web, {
        resourceKind: null,
        resourceId: null,
        metadata: null
      })
  ],
  [
    "web pane half set",
    (nav) => patchPane(nav, workspaceIds.home, paneIds.web, { resourceKind: "url" })
  ],
  [
    "web pane moved",
    (nav) => patchPane(nav, workspaceIds.home, paneIds.web, { position: "0000000000001" })
  ],
  [
    "web pane shows the side chat",
    (nav) =>
      patchPane(nav, workspaceIds.home, paneIds.web, {
        paneType: "chat",
        providerId: "codevisor",
        resourceKind: "session",
        resourceId: sessionIds.side
      })
  ],
  [
    "reorder with an unknown pane",
    (nav) => reorderPanes(nav, workspaceIds.home, [paneIds.missing, paneIds.web])
  ],
  [
    "promote a missing pane",
    (nav) => checkPanePromotion(nav, workspaceIds.home, paneIds.missing, conformanceProjects.app)
  ],
  [
    "promote in a missing workspace",
    (nav) => checkPanePromotion(nav, "missing", paneIds.web, conformanceProjects.app)
  ],
  [
    "promote into a missing chat",
    (nav) =>
      promotePane(nav, workspaceIds.home, paneIds.web, { id: sessionIds.missing, title: "" }, "x")
  ],
  ["move a missing chat", (nav) => nav.setSessionWorkspace(sessionIds.missing, workspaceIds.home)],
  ["delete a pane in a missing workspace", (nav) => nav.deletePane("missing", paneIds.web)],
  [
    "ensure home from another project",
    (nav) => ensureWorkspace(nav, workspaceIds.home, conformanceProjects.site, { name: "x" })
  ],
  [
    "ensure a fresh workspace",
    (nav) =>
      ensureWorkspace(nav, workspaceIds.fresh, conformanceProjects.app, {
        name: "fresh",
        rootDirectory: "/code/app/worktrees/fresh"
      })
  ],
  [
    "a chat outside any workspace",
    (_nav, store) =>
      store.insertSession(session(sessionIds.placed, null, "2026-06-01T00:00:09Z", "Placed"))
  ],
  [
    "place a chat in a missing workspace",
    (nav) =>
      Effect.flatMap(nav.rows.session(sessionIds.placed), (placed) =>
        nav.placeSessionInNewWorkspace(
          workspaceIds.placed,
          conformanceProjects.app,
          placed!,
          undefined
        )
      )
  ],
  [
    "place a chat in another project's workspace",
    (nav) =>
      Effect.flatMap(nav.rows.session(sessionIds.placed), (placed) =>
        nav.placeSessionInNewWorkspace(
          workspaceIds.placed,
          conformanceProjects.site,
          placed!,
          undefined
        )
      )
  ],
  [
    "place a chat in a new workspace",
    (nav) =>
      Effect.gen(function* () {
        yield* ensureWorkspace(nav, workspaceIds.placed, conformanceProjects.app, {
          name: "placed"
        })
        const placed = yield* nav.rows.session(sessionIds.placed)
        return yield* nav.placeSessionInNewWorkspace(
          workspaceIds.placed,
          conformanceProjects.app,
          placed!,
          { id: paneIds.stolen, title: "Placed" }
        )
      })
  ],
  [
    "an untitled chat in fresh",
    (nav, store) =>
      addSession(
        nav,
        store,
        session(sessionIds.untitled, workspaceIds.fresh, "2026-06-01T00:00:10Z")
      )
  ],
  ["the harness titles it", (nav) => nav.harnessTitle(sessionIds.untitled, "Ship the docs")],
  ["the side chat leaves every workspace", (nav) => nav.setSessionWorkspace(sessionIds.side, null)],
  ["close the stolen pane", (nav) => closePane(nav, workspaceIds.home, paneIds.stolen)],
  ["close in a missing workspace", (nav) => closePane(nav, "missing", paneIds.stolen)],
  [
    "delete the main chat",
    (nav, store) =>
      Effect.gen(function* () {
        yield* nav.deleteSessionPanes(sessionIds.main)
        yield* store.deleteSession(sessionIds.main)
        yield* nav.sessionDeleted(sessionIds.main, workspaceIds.home)
      })
  ],
  [
    "delete side",
    (nav) =>
      Effect.andThen(
        archiveForRemoval(nav, workspaceIds.side),
        removeArchivedWorkspace(nav, workspaceIds.side)
      )
  ],
  ["delete a missing workspace", (nav) => archiveForRemoval(nav, workspaceIds.side)]
]

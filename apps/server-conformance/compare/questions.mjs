const UNKNOWN = "00000000-0000-4000-8000-000000000000"
const HARNESSES = ["codex", "claude-code", "opencode", "pi", "nothing"]
const NAMESPACES = [
  "client-preferences",
  "settings",
  "harnesses",
  "workspace-sections",
  "bot-sections",
  "mcps",
  "harness-accounts",
  "feature-flags",
  "nothing"
]
const SOCKET = "a socket, which the app kit compares"

const STREAM = "a stream without an end, which the server kit compares"
const WEB = "comes from the web"

const notAsked = {
  "/v1/events": STREAM,
  "/v1/sessions/:id/events": STREAM,
  "/v1/browser-use/extension/web-store": WEB,
  "/v1/sessions/:id/mirrors/:machine/wait": "only takes POST",
  "/v1/link-previews": WEB,
  "/v1/link-previews/image": WEB,
  "/v1/tool-icons/site": WEB
}

export const whyNotAsked = (route) => (route.endsWith("/socket") ? SOCKET : notAsked[route])

export const questionsFrom = (ids) => {
  const chats = [...ids.chats, UNKNOWN].map((id) => ({ id }))
  const workspaces = [...ids.workspaces, UNKNOWN].map((workspaceId) => ({ workspaceId }))
  const projects = [...ids.projects, UNKNOWN].map((id) => ({ id }))
  const folders = [...ids.folders, "/nowhere", "relative"]
  const inFolders = (more) => folders.flatMap((path) => more.map((query) => ({ path, ...query })))
  const bots = [...ids.bots, UNKNOWN].map((id) => ({ id }))
  const harnesses = HARNESSES.map((id) => ({ id }))

  return {
    "/v1/agents": [{}, { last: 20 }, { query: "server" }, { kinds: "bot" }],
    "/v1/agents/:id": each([...chats, ...ids.bots.map((id) => ({ id }))]),
    "/v1/agents/:id/items/:itemId": ids.items.map(({ chat, item }) => ({ id: chat, itemId: item })),
    "/v1/agents/:id/search": crossed(chats.slice(0, 40), [
      { query: "test" },
      { query: "test", last: 3 },
      { tool: "Ran" }
    ]),
    "/v1/bots/:id": each(bots),
    "/v1/bots/:id/messages": each(bots),
    "/v1/bots/:id/threads": each(bots),
    "/v1/capabilities": [{}, { harnessId: "codex" }, { harnessId: "codex", cwd: folders[0] }],
    "/v1/feed": [{}, { limit: 5 }],
    "/v1/feed/people": [{}, { query: "a" }],
    "/v1/files/:id": crossed(
      [...ids.files, UNKNOWN].map((id) => ({ id })),
      [{}, { preview: "1" }]
    ),
    "/v1/fs/git/diff": inFolders([
      {},
      { mode: "uncommitted" },
      { mode: "branch", base: "main" },
      { mode: "nothing" }
    ]),
    "/v1/fs/git/pull-request": inFolders([{}]),
    "/v1/fs/git/refs": inFolders([{}]),
    "/v1/fs/list": inFolders([{}, { showHidden: "true" }]),
    "/v1/fs/entries": inFolders([{}, { showHidden: "true" }]),
    "/v1/fs/search": inFolders([{ query: "file-1" }, { query: "" }, { query: "src/file-29" }]),
    "/v1/harnesses": [{}, { include: "lifecycle" }],
    "/v1/harnesses/:id/accounts": each(harnesses),
    "/v1/harnesses/:id/agent-sessions": each(harnesses),
    "/v1/harnesses/:id/shared-accounts": each(harnesses),
    "/v1/mcps/:id/machine-state": each([...ids.mcps, UNKNOWN].map((id) => ({ id }))),
    "/v1/mcps/:id/tools": each([...ids.mcps, UNKNOWN].map((id) => ({ id }))),
    "/v1/plugins/catalog": [{}, { query: "mail" }],
    "/v1/plugins/catalog/:id": each(["github", "linear", "nothing"].map((id) => ({ id }))),
    "/v1/plugins/events/subscriptions": [{}, { sessionId: ids.chats[0] }],
    "/v1/plugins/events/types": [{}, { query: "issue" }],
    "/v1/plugins/search": [{}, { query: "mail" }],
    "/v1/projects/:id/git/branches": each(projects),
    "/v1/projects/:id/saved-work": each(projects),
    "/v1/projects/:id/setup-source": each(projects),
    "/v1/projects/:id/worktrees": each(projects),
    "/v1/projects/recommendations": [{}, { limit: 3 }],
    "/v1/sessions": [{}, { createdByAgentId: ids.chats[0] }, { label: "a=b" }],
    "/v1/sessions/:id": each(chats),
    "/v1/sessions/:id/branch-diff": each(chats.slice(0, 30)),
    "/v1/sessions/:id/context": each(chats.slice(0, 30)),
    "/v1/sessions/:id/conversation": each(chats.slice(0, 30)),
    "/v1/sessions/:id/jobs": each(chats),
    "/v1/sessions/:id/messages": each(chats.slice(0, 30)),
    "/v1/sessions/:id/mirrors": each(chats.slice(0, 30)),
    "/v1/sessions/:id/queue": each(chats),
    "/v1/sessions/:id/threads": each(chats.slice(0, 30)),
    "/v1/sessions/:id/subscriptions": each(chats),
    "/v1/sessions/:id/transcript": crossed(chats, [{}, { limit: 5 }, { limit: 100 }, { limit: 0 }]),
    "/v1/sessions/:id/transcript/:itemId/body": ids.entries.map(({ chat, item, key }) => ({
      id: chat,
      itemId: item,
      key,
      field: "text"
    })),
    "/v1/sessions/:id/transcript/:itemId/details": ids.items.map(({ chat, item }) => ({
      id: chat,
      itemId: item
    })),
    "/v1/sync/:namespace": each(
      [...new Set([...ids.namespaces, ...NAMESPACES])].map((namespace) => ({ namespace }))
    ),
    "/v1/workspaces/:id/exec-tasks": each(workspaces.map(({ workspaceId: id }) => ({ id }))),
    "/v1/workspaces/:id/mirrors": each(workspaces.map(({ workspaceId: id }) => ({ id }))),
    "/v1/workspaces/:workspaceId/files": each(workspaces),
    "/v1/workspaces/:workspaceId/git": each(workspaces),
    "/v1/workspaces/:workspaceId/links": crossed(workspaces, [{}, { limit: 2 }]),
    "/v1/workspaces/:workspaceId/media": crossed(workspaces, [{}, { limit: 2 }]),
    "/v1/workspaces/:workspaceId/photos": crossed(workspaces, [{}, { limit: 2 }]),
    "/v1/workspaces/:workspaceId/size": each(workspaces.slice(0, 20))
  }
}

export const nextPages = {
  "/v1/agents/:id/search": ["next", "next"],
  "/v1/feed": ["next", "before"],
  "/v1/sessions/:id/transcript": ["nextBefore", "before"],
  "/v1/sessions/:id/transcript/:itemId/body": ["nextPosition", "position"],
  "/v1/sessions/:id/transcript/:itemId/details": ["nextAfter", "after"],
  "/v1/workspaces/:workspaceId/links": ["nextBefore", "before"],
  "/v1/workspaces/:workspaceId/media": ["nextBefore", "before"],
  "/v1/workspaces/:workspaceId/photos": ["nextBefore", "before"]
}

export const pathOf = (route, values) => {
  const left = { ...values }
  const path = route.replaceAll(/:(\w+)/g, (_, name) => {
    const value = left[name] ?? UNKNOWN
    delete left[name]
    return encodeURIComponent(value)
  })
  const query = new URLSearchParams(left).toString()
  return query === "" ? path : `${path}?${query}`
}

const each = (all) => all

const crossed = (all, queries) =>
  all.flatMap((one) => queries.map((query) => ({ ...one, ...query })))

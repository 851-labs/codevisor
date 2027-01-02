const idOf = (kind, at = 1) => `${String(at).padStart(8, "0")}-${kind}-4000-8000-00000000000a`

export const made = {
  chat: idOf("c001"),
  second: idOf("c001", 2),
  fromWorkspace: idOf("c001", 3),
  workspace: idOf("b001"),
  emptied: idOf("b001", 2),
  project: idOf("a001"),
  bot: idOf("d001"),
  post: idOf("e001"),
  answer: idOf("e001", 2),
  review: idOf("f001"),
  notes: idOf("f001", 2)
}

const put = (path, body) => ({ method: "PUT", path, body })
const post = (path, body = {}) => ({ method: "POST", path, body })
const patch = (path, body) => ({ method: "PATCH", path, body })
const drop = (path) => ({ method: "DELETE", path })
const keeping = (names, change) => ({ ...change, keep: names })
const hearing = (words, change) => ({ ...change, hears: words })
const position = (at) => `${(0xf00000000000 + at).toString(16)}8`

export const changes = (ids, home) => [
  post("/v1/harnesses/auth/refresh"),
  ...projects(ids, home),
  ...workspaces(ids),
  ...chats(ids),
  ...turns(),
  ...oldChats(ids),
  ...bots(ids),
  ...feed(),
  ...settings(ids),
  ...endings(ids)
]

const projects = (ids, home) => [
  post("/v1/fs/mkdir", { path: `${home}/projects/new folder` }),
  post("/v1/fs/mkdir", { path: `${home}/projects/new folder` }),
  post("/v1/fs/mkdir", { path: `${home}/projects/new folder`, conflict: "keepBoth" }),
  post("/v1/projects", { id: made.project, folderPath: `${home}/projects/new folder` }),
  post("/v1/projects", { folderPath: `${home}/projects/new folder` }),
  keeping({ missing: "id" }, post("/v1/projects", { folderPath: `${home}/projects/missing` })),
  patch(`/v1/projects/${made.project}`, { name: "Renamed 名前" }),
  patch(`/v1/projects/${made.project}`, { defaultRunLocation: "newWorktree" }),
  patch(`/v1/projects/${ids.projects[0]}`, { worktreeBase: { remote: "origin", branch: "main" } }),
  patch(`/v1/projects/${ids.projects[0]}`, { worktreeBase: null }),
  keeping({ scratch: "id", drawn: "name" }, post("/v1/projects/scratch"))
]

const workspaces = (ids) => [
  keeping(
    { worktree: "path" },
    post(`/v1/projects/${ids.projects[0]}/worktrees`, { name: "compared" })
  ),
  post(`/v1/projects/${ids.projects[0]}/worktrees`, { name: "compared" }),
  put(`/v1/workspaces/${made.workspace}`, {
    projectId: ids.projects[0],
    name: "Compared",
    hasCustomName: false,
    rootDirectory: "$worktree"
  }),
  put(`/v1/workspaces/${made.emptied}`, {
    projectId: ids.projects[1],
    name: "Emptied",
    hasCustomName: true,
    sidebarPosition: position(5)
  }),
  patch(`/v1/workspaces/${made.workspace}`, { name: "Renamed", hasCustomName: true }),
  patch(`/v1/workspaces/${made.workspace}`, { labels: { team: "one", "": "odd" } }),
  patch(`/v1/workspaces/${made.workspace}`, { labels: { team: "one" } }),
  patch(`/v1/workspaces/${ids.workspaces[0]}`, { sidebarOrder: { position: position(1) } }),
  patch(`/v1/workspaces/${ids.workspaces[1]}`, {
    sidebarOrder: { position: position(2), expectedRevision: 77 }
  }),
  patch(`/v1/workspaces/${ids.workspaces[2]}`, { isArchived: true }),
  patch(`/v1/workspaces/${ids.workspaces[2]}`, { isArchived: false })
]

const chats = (ids) => [
  post("/v1/sessions", {
    id: made.chat,
    projectId: ids.projects[0],
    harnessId: "codex",
    workspaceId: made.workspace
  }),
  post("/v1/sessions", {
    id: made.second,
    projectId: ids.projects[1],
    harnessId: "codex",
    deferAgentSession: true,
    title: "Waits for its agent",
    labels: { a: "b" }
  }),
  keeping(
    { nameless: "id" },
    post("/v1/sessions", { projectId: ids.projects[0], harnessId: "codex" })
  ),
  post("/v1/sessions", { projectId: ids.projects[0], harnessId: "nothing" }),
  patch(`/v1/sessions/${made.chat}`, { title: "A first name", titleIntent: "fallback" }),
  patch(`/v1/sessions/${made.chat}`, { title: "My own name", titleIntent: "rename" }),
  patch(`/v1/sessions/${made.chat}`, { title: "A later name", titleIntent: "fallback" }),
  patch(`/v1/sessions/${made.chat}`, { labels: { colour: "red" } }),
  patch(`/v1/sessions/${made.second}`, { sidebarPosition: position(9) }),
  patch(`/v1/sessions/${made.second}`, { workspaceId: made.workspace }),
  patch("/v1/sessions/$nameless", { projectId: ids.projects[2] }),
  put(`/v1/workspaces/${made.workspace}/panes/${made.review}`, {
    providerId: "review",
    paneType: "review",
    title: "Review",
    metadata: JSON.stringify({ base: "main" })
  }),
  put(`/v1/workspaces/${made.workspace}/panes/${made.notes}`, {
    providerId: "browser",
    paneType: "browser",
    title: "Notes"
  }),
  patch(`/v1/workspaces/${made.workspace}/panes/${made.review}`, { title: "Changes" }),
  patch(`/v1/workspaces/${made.workspace}/panes/${made.review}`, { metadata: null }),
  post(`/v1/workspaces/${made.workspace}/panes/reorder`, { paneIds: [made.notes, made.review] }),
  post(`/v1/workspaces/${made.workspace}/panes/${made.review}/close`),
  drop(`/v1/workspaces/${made.workspace}/panes/${made.review}`)
]

const turns = () => [
  post(`/v1/sessions/${made.chat}/open`, {
    session: { projectId: "$project", harnessId: "codex" },
    transcriptLimit: 20
  }),
  hearing(
    "It is done.",
    post(`/v1/sessions/${made.chat}/prompt`, { text: "hello", messageId: idOf("0001") })
  ),
  post(`/v1/sessions/${made.chat}/unread`),
  post(`/v1/sessions/${made.chat}/read`, { throughSequence: 1 }),
  hearing("Still working", post(`/v1/sessions/${made.chat}/prompt`, { text: "long" })),
  ...["one", "two", "three"].map((text) =>
    keeping({ [text]: "queueItemId" }, post(`/v1/sessions/${made.chat}/prompt`, { text }))
  ),
  patch(`/v1/sessions/${made.chat}/queue`, { queueItemIds: ["$three", "$one"] }),
  patch(`/v1/sessions/${made.chat}/queue/$one`, { text: "one, changed" }),
  drop(`/v1/sessions/${made.chat}/queue/$two`),
  drop(`/v1/sessions/${made.chat}/queue/$two`),
  hearing("Heard three.", post(`/v1/sessions/${made.chat}/cancel`)),
  hearing("Still working", post(`/v1/sessions/${made.chat}/prompt`, { text: "long" })),
  keeping({ now: "queueItemId" }, post(`/v1/sessions/${made.chat}/prompt`, { text: "one" })),
  hearing("Heard one.", post(`/v1/sessions/${made.chat}/queue/$now/send-now`)),
  post(`/v1/sessions/${made.chat}/config`, { configId: "model", value: "gpt-b" }),
  post(`/v1/sessions/${made.chat}/config`, { configId: "nothing", value: "x" }),
  post(`/v1/sessions/${made.chat}/mode`, { modeId: "agent" }),
  post(`/v1/sessions/${made.chat}/mode`, { modeId: "nothing" }),
  post(`/v1/sessions/${made.chat}/goal`, { objective: "Finish", tokenBudget: 1000 }),
  drop(`/v1/sessions/${made.chat}/goal`),
  hearing("fails", post(`/v1/sessions/${made.chat}/prompt`, { text: "fail" })),
  keeping({ forked: "id" }, post(`/v1/sessions/${made.chat}/fork`)),
  hearing("It is done.", post("/v1/sessions/$forked/prompt", { text: "hello" })),
  hearing("It is done.", post(`/v1/sessions/${made.second}/prompt`, { text: "hello" })),
  keeping(
    { told: "id" },
    post(`/v1/sessions/${made.chat}/subscriptions`, {
      targetSessionId: made.second,
      events: ["turn_ended"]
    })
  ),
  hearing("Heard about it.", post(`/v1/sessions/${made.second}/prompt`, { text: "hello" })),
  drop(`/v1/sessions/${made.chat}/subscriptions/$told`)
]

const oldChats = (ids) => [
  patch(`/v1/sessions/${ids.chats[7]}`, { title: "An old chat", titleIntent: "rename" }),
  patch(`/v1/sessions/${ids.chats[7]}`, { workspaceId: made.emptied }),
  post(`/v1/sessions/${ids.chats[8]}/unread`),
  post(`/v1/agents/${ids.chats[8]}/archive`),
  post(`/v1/agents/${ids.chats[9]}/detach`),
  drop(`/v1/sessions/${ids.chats[10]}`),
  drop(`/v1/sessions/${ids.chats[10]}`),
  post(`/v1/sessions/${ids.chats[10]}/prompt`, { text: "hello" })
]

const bots = (ids) => [
  post("/v1/bots", {
    id: made.bot,
    name: "Comparer",
    symbolName: "star",
    harnessId: "codex",
    projectIds: [ids.projects[0]]
  }),
  patch(`/v1/bots/${made.bot}`, { name: "Renamed" }),
  patch(`/v1/bots/${made.bot}`, { about: "Compares two servers" }),
  post(`/v1/bots/${made.bot}/projects`, { projectId: ids.projects[1] }),
  drop(`/v1/bots/${made.bot}/projects/${ids.projects[0]}`),
  keeping({ twin: "id" }, post(`/v1/bots/${made.bot}/fork`, { harnessId: "codex", name: "Twin" })),
  patch("/v1/bots/$twin", { isArchived: true }),
  patch("/v1/bots/$twin", { isArchived: false }),
  drop("/v1/bots/$twin")
]

const feed = () => [
  post("/v1/feed/posts", { id: made.post, text: "Finished *comparing*" }),
  post("/v1/feed/posts", { id: made.answer, text: "Well done", replyToId: made.post }),
  put(`/v1/feed/posts/${made.post}/like`, { liked: true }),
  put(`/v1/feed/posts/${made.post}/like`, { liked: false }),
  drop(`/v1/feed/posts/${made.answer}`),
  post("/v1/feed/posts", { text: "" })
]

const settings = (ids) => [
  ...["client-preferences", "settings", "workspace-sections"].map((namespace) =>
    put(`/v1/sync/${namespace}`, {
      entries: [
        entry("compared", { a: 1, list: [true, null, "x"] }, 1_790_000_000_000),
        entry("gone", null, 1_790_000_000_000, { deleted: true })
      ]
    })
  ),
  put("/v1/sync/settings", { entries: [entry("compared", "older", 1_700_000_000_000)] }),
  patch("/v1/harnesses/codex", { enabled: false }),
  patch("/v1/harnesses/codex", { enabled: true }),
  patch("/v1/harnesses/nothing", { enabled: true }),
  keeping({ account: "id" }, post("/v1/harnesses/codex/accounts", { label: "Second" })),
  patch("/v1/harnesses/codex/accounts/$account", { label: "Renamed" }),
  drop("/v1/harnesses/codex/accounts/$account"),
  put("/v1/feature-flags/nothing", { enabled: true }),
  keeping(
    { tool: "id" },
    post("/v1/mcps", {
      name: "Compared",
      transport: "stdio",
      command: "true",
      env: { SECRET: "value" },
      enabled: false
    })
  ),
  patch("/v1/mcps/$tool", { name: "Renamed", args: ["--quiet"], removeEnv: ["SECRET"] }),
  put("/v1/mcps/$tool/machine-state", { enabled: false }),
  patch(`/v1/projects/${ids.projects[0]}/mcps/$tool`, { enabled: true }),
  drop("/v1/mcps/$tool"),
  post("/v1/skills", { name: "compared", description: "Compares", content: "Look twice." }),
  post("/v1/skills", { name: "compared", description: "Again" }),
  post("/v1/skills", { name: "Not a name!", description: "Odd" }),
  drop("/v1/skills/compared"),
  keeping(
    { profile: "id" },
    post("/v1/sandbox-profiles", { name: "Small", provider: "e2b", values: { cpus: 2 } })
  ),
  put("/v1/sandbox-profiles/$profile", { name: "Smaller", provider: "e2b", values: {} }),
  drop("/v1/sandbox-profiles/$profile")
]

const entry = (key, value, wallMs, more = {}) => ({
  key,
  value,
  timestamp: { wallMs, counter: 0, deviceId: "compared" },
  ...more
})

const endings = (ids) => [
  post(`/v1/workspaces/${made.workspace}/archive`),
  post(`/v1/workspaces/${made.workspace}/archive`),
  patch(`/v1/workspaces/${made.workspace}`, { isArchived: false }),
  drop(`/v1/workspaces/${made.emptied}`),
  drop(`/v1/workspaces/${made.emptied}`),
  drop(`/v1/sessions/$forked`),
  drop(`/v1/projects/${made.project}`),
  drop(`/v1/projects/${ids.projects[3]}`)
]

const WOULD_ACT = new Set([
  "POST /v1/shutdown",
  "POST /v1/restart/drain",
  "POST /v1/update/apply",
  "POST /v1/updates/run",
  "POST /v1/desktop/replace-old",
  "POST /v1/desktop/start",
  "POST /v1/auth/connection-token/rotate",
  "POST /v1/first-run/claude-code-login"
])

export const mistakes = (routes) =>
  routes
    .filter((line) => !WOULD_ACT.has(line))
    .map((line) => {
      const [method, route] = line.split(" ")
      const path = route.replaceAll(/:\w+/g, idOf("9999"))
      return { method, route, path, body: method === "DELETE" ? undefined : ["not", "an object"] }
    })

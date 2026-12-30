export function botSetup() {
  const prefix = "/v1/sessions/fern-session"
  const probe = "GET " + prefix + "/transcript?limit=1&before=0"
  const createdAt = "2026-11-10T12:34:56.000Z"
  const home = { serverId: "local", projectId: "fern-project", workspaceId: "fern-home", createdAt }
  const session = { ...home, id: "fern-session", sidebarState: "idle" }
  const bot = { ...home, id: "fern", sessionId: session.id, name: "Fern", isArchived: false }
  const conversation = {
    messages: [
      { id: "welcome", sessionId: session.id, sender: "bot", sequence: 1, text: "Hello", createdAt }
    ],
    hasMore: false,
    working: false
  }
  const context = { items: [], eventCursor: 4 }
  function register(pages) {
    const listing = pages.get("/v1/navigation")
    listing.projects.push({ id: home.projectId, createdAt, isBot: true })
    listing.workspaces.push({
      ...home,
      id: home.workspaceId,
      mainSessionId: session.id,
      isArchived: false
    })
    listing.sessions.push(session)
    pages.set("/v1/bots", [bot])
    pages.set("/v1/sync/bot-sections", { namespace: "bot-sections", entries: [] })
    pages.set(prefix + "/conversation", conversation)
  }
  const routes = {
    [probe]: () => ({
      status: 200,
      body: { eventCursor: context.eventCursor, items: [], hasNewer: false, hasMore: false }
    }),
    ["GET " + prefix + "/transcript?limit=32"]: () => ({ status: 200, body: context })
  }
  return { session, bot, register, context, conversation, probe, routes }
}

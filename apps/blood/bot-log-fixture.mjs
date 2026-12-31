import { botSetup } from "./bot-home-fixture.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"

export async function botTranscript(t, options = {}) {
  const sample = botSetup()
  const { session, bot, routes } = sample
  bot.mascot = { color: "sky", hat: "none", eyewear: "none" }
  const server = await (process.platform === "win32" ? localServer : managedServer)(t, {
    routes,
    ...options
  })
  const { pages } = server
  sample.register(pages)
  const data = await registerSession(sample, pages, server.root)
  const project = data.navigation.projects.find((row) => row.id === session.projectId)
  Object.assign(project, { name: "Fern", serverId: session.serverId })
  const feature = { id: "developerMode", title: "Developer Mode", description: "", enabled: true }
  pages.set("/v1/feature-flags", { flags: [feature] })
  pages.set("/v1/workspaces/" + session.workspaceId + "/size", { bytes: 4096 })
  const { page } = data
  const item = (sequence, text, extra = {}) => ({
    id: "line-" + sequence,
    sessionId: session.id,
    sequence,
    text,
    role: "assistant",
    createdAt: session.createdAt,
    updatedAt: session.createdAt,
    revision: 3,
    hasDetails: false,
    isGenerating: false,
    ...extra
  })
  const user = (n, text) => item(n, text, { role: "user", messageId: "prompt-" + n })
  Object.assign(page, {
    hasMore: true,
    nextBefore: "3",
    items: [
      user(3, "Check the colors in the sidebar."),
      item(4, "The **sidebar** has enough contrast in both appearances.", { hasDetails: true }),
      user(5, "How about keyboard navigation?"),
      item(6, "Tab through the controls and press Return to select a workspace.")
    ]
  })
  page.conversation = page.items.map(({ id, role, messageId, text, createdAt, isGenerating }) => ({
    id,
    role,
    messageId,
    text,
    createdAt,
    isGenerating
  }))
  const older = {
    eventCursor: 10,
    hasMore: false,
    hasNewer: true,
    items: [user(1, "Hi, Fern."), item(2, "Hello! What should we review?")]
  }
  const path = "/v1/sessions/" + session.id + "/transcript"
  const history = "GET " + path + "?limit=16&before=3"
  routes[history] = () => ({ status: 200, body: older })
  const details = path + "/line-4/details"
  const text = "Comparing the sidebar in light and dark mode."
  const entries = [
    {
      position: 1,
      key: "summary",
      revision: 1,
      payload: {
        sessionUpdate: "agent_message_patch",
        chatItemId: "line-4",
        phase: "commentary",
        offset: 0,
        text,
        totalLength: text.length
      }
    },
    {
      position: 2,
      key: "tool:check",
      revision: 2,
      payload: {
        sessionUpdate: "tool_call",
        kind: "read",
        title: "Read Sidebar.swift",
        toolCallId: "check",
        statePosition: 2,
        stateRevision: 2,
        isSnapshot: true,
        status: "completed",
        rawInput: "private-in",
        rawOutput: "private-out",
        content: [{ type: "content", content: { type: "text", text: "Both palettes passed." } }]
      }
    }
  ]
  const activity = {
    itemId: "line-4",
    revision: 3,
    sessionId: session.id,
    entries,
    eventCursor: 10
  }
  pages.set(details, activity)
  return { ...sample, ...data, ...server, feature, older, history, details, activity }
}

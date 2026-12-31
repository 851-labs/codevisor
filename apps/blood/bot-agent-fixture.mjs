import { botSetup } from "./bot-home-fixture.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { chat, mirrorTranscript } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"

export const childId = "ae957c8e-f8dd-44ad-a12c-1f84bce39b50"
export const nestedId = "a2f81010-82a0-4221-a64d-23b0ecbb05a1"

export async function fernAgents(t) {
  const fixture = botSetup()
  const { bot, register, routes } = fixture
  const start = process.platform === "win32" ? localServer : managedServer
  const server = await start(t, { routes })
  register(server.pages)
  const { navigation, path } = await registerSession(fixture, server.pages, server.root)
  const home = navigation.projects.find((p) => p.id === bot.projectId)
  Object.assign(home, { name: "Fern", origin: "codevisor", serverId: bot.serverId })
  Object.assign(home.locations[0], { id: "fern-location", createdAt: bot.createdAt })
  Object.assign(bot, { projects: [], mascot: { color: "sky", hat: "beret", eyewear: "none" } })
  const sent = []
  function agent(id, title, parent, text) {
    const { detail } = chat(path)
    const session = detail.session
    delete session.workspaceId
    Object.assign(session, {
      id,
      title,
      projectId: home.id,
      checkoutId: fixture.session.checkoutId,
      createdBy: "agent",
      createdByAgentId: parent,
      createdByAgentMachineId: "local",
      agentSessionId: id + "-provider"
    })
    const [request, response] = detail.items
    for (const row of detail.items) row.sessionId = id
    Object.assign(request, {
      sentByAgentId: parent,
      sentByAgentMachineId: "local",
      text: "Check the sidebar in both appearances."
    })
    response.text = text
    mirrorTranscript(detail)
    const summary = structuredClone(session)
    navigation.sessions.push(summary)
    const base = "/v1/sessions/" + id
    server.pages.set(base, detail)
    server.pages.set(base + "/queue", detail.promptQueue)
    routes["POST " + base + "/prompt"] = (body) => {
      sent.push({ id, body })
      const message = {
        ...request,
        sequence: 3,
        revision: 1,
        id: "followup",
        text: body.text,
        messageId: body.messageId
      }
      delete message.sentByAgentId
      delete message.sentByAgentMachineId
      detail.items.push(message, {
        ...response,
        id: "confirmed",
        sequence: 4,
        revision: 1,
        text: "Checked the spacing. Both rows line up."
      })
      mirrorTranscript(detail)
      detail.eventCursor += 2
      return {
        status: 202,
        body: { sessionId: id, accepted: true, queueItemId: body.messageId, delivered: "sent" }
      }
    }
    return { detail, session, summary, base }
  }
  const child = agent(
    childId,
    "Sidebar review",
    bot.sessionId,
    "The labels line up in both light and dark mode. I asked Contrast to check the new colors."
  )
  const nested = agent(nestedId, "Contrast", childId, "Both variants meet the contrast target.")
  return { ...server, fixture, bot, navigation, sent, child, nested, project: home }
}

import { botSetup } from "./bot-home-fixture.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"

export const deleteRequest = "DELETE /v1/bots/fern"
export const archivedAt = "2026-12-28T10:00:00.000Z"

export async function archivedFern(t) {
  const fixture = botSetup()
  const { bot, register, routes } = fixture
  const transport = process.platform === "win32" ? localServer : managedServer
  const server = await transport(t, { routes })
  register(server.pages)
  const session = await registerSession(fixture, server.pages, server.root)
  Object.assign(bot, {
    isArchived: true,
    archivedAt,
    projects: [],
    mascot: { color: "sky", hat: "beret", eyewear: "none" }
  })
  const { navigation } = session
  const project = navigation.projects.find((row) => row.id === bot.projectId)
  Object.assign(project, { name: "Fern", serverId: bot.serverId })
  const erase = () => {
    server.pages.set("/v1/bots", [])
    navigation.projects = navigation.projects.filter((row) => row.id !== bot.projectId)
    navigation.sessions = navigation.sessions.filter((row) => row.projectId !== bot.projectId)
    navigation.workspaces = navigation.workspaces.filter((row) => row.projectId !== bot.projectId)
    navigation.panes = navigation.panes.filter((row) => row.workspaceId !== bot.workspaceId)
    navigation.checkouts = navigation.checkouts.filter((row) => row.projectId !== bot.projectId)
    navigation.eventCursor++
  }
  const bodies = []
  routes[deleteRequest] = (body) => {
    bodies.push(body)
    erase()
    return { status: 204 }
  }
  return { ...fixture, ...server, ...session, project, erase, bodies }
}

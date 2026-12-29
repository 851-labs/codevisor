import { createdAt, later, mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"

export const questionId = "call:View/7?part=2"
export const sideId = "0b507e88-3fe1-4eeb-bfb2-a91c66b945e1"
export const permissionId = "736fe1bc-8f29-48dd-84f0-16fc8e279b52"

export async function questionServer(t, { managed = false, side = false } = {}) {
  const routes = {}
  const start = managed ? managedServer : localServer
  const { root, home, pages, requests, detail } = await start(t, { routes })
  const navigation = pages.get("/v1/navigation")
  const info = pages.get("/v1/info")
  waitingChat({ navigation, detail })
  if (side) addSideChat(navigation, pages, detail)

  const bodies = []
  function respond(response, { id = sessionId, nextMachine, request = questionId } = {}) {
    const path = "/v1/sessions/" + id + "/questions/" + encodeURIComponent(request) + "/answer"
    routes["POST " + path] = (body) => {
      bodies.push(body)
      if (nextMachine) info.machineId = nextMachine
      return response
    }
  }

  const writes = () => requests.filter((request) => !request.startsWith("GET "))
  return { root, home, navigation, detail, info, pages, routes, respond, bodies, writes }
}

export function replaceQuestion(detail, pending) {
  const { questionId: id, questions, message } = pending
  const payload = { questions: structuredClone(questions) }
  if (message !== undefined) payload.message = message
  const owner = detail.items.at(-1)
  owner.interactions = [{ id, kind: "question", payload }]
  owner.revision++
  detail.pendingQuestion = pending
  detail.eventCursor++
}

export function parkQuestion({ detail }, stopKind) {
  const turn = detail.items.at(-1)
  turn.stopKind = stopKind
  turn.stopReason = stopKind === "pausedForUpdate" ? "cancelled" : "end_turn"
  turn.revision++
  detail.eventCursor++
}

export function requestPermission(server) {
  setSession(server, { actionRequiredKind: "approval" })
  server.navigation.eventCursor++
  replaceQuestion(server.detail, {
    sessionUpdate: "question",
    serverId: server.detail.session.serverId,
    questionId: permissionId,
    questions: [
      {
        id: "approval",
        header: "Permissions",
        question: "Grant the requested permissions?",
        options: [{ label: "Allow" }, { label: "Deny" }],
        allowsOther: false,
        isApproval: true
      }
    ]
  })
}

function waitingChat(page) {
  setSession(page, {
    createdBy: "user",
    sidebarState: "waitingForUser",
    sidebarStateChangedAt: later,
    updatedAt: later,
    latestAttentionSequence: 0,
    lastSeenAttentionSequence: 0,
    unreadCount: 0,
    actionRequired: true,
    actionRequiredKind: "question",
    usage: {}
  })

  const { detail } = page
  const [prompt, turn] = detail.items
  prompt.id = "e7592013-5bb7-41ab-b364-cff24950c8a4"
  prompt.text = "Explore the layout."
  setCommentary(turn, "8dce4508-8579-49aa-9211-382bbe688243", "provider-turn-main")
  mirrorTranscript(detail)
  detail.nextAfter = "after:" + turn.sequence
  detail.usage = {}
  replaceQuestion(detail, {
    sessionUpdate: "question",
    serverId: detail.session.serverId,
    questionId,
    autoResolutionMs: 30000,
    questions: [
      {
        id: "view-field-81",
        header: "Layout",
        question: "Which view?",
        options: [{ label: "List", description: "Compact rows" }, { label: "Grid" }],
        allowsOther: false
      },
      { id: "city-field-92", question: "Which city?", options: [], allowsOther: true }
    ]
  })
}

function setCommentary(turn, id, turnId) {
  const text = "I need two choices."
  const messageId = "provider-text-34"
  const field = {
    name: "text",
    revision: 3,
    encoding: "text",
    sizeBytes: text.length * 2,
    pageCount: 1,
    generation: 0
  }
  Object.assign(turn, {
    id,
    turnId,
    text,
    messageId,
    phase: "commentary",
    isGenerating: false,
    startedAt: createdAt,
    endedAt: later,
    hasDetails: true,
    textGeneration: field.generation,
    textRevision: field.revision,
    textPosition: 3,
    textResource: { itemId: id, entryKey: "message::" + messageId, fields: [field] }
  })
}

function addSideChat(navigation, pages, detail) {
  const side = structuredClone(detail)
  Object.assign(side.session, { id: sideId, title: "Side chat", agentSessionId: "side-thread" })
  const [prompt, turn] = side.items
  prompt.id = "d6b359f3-bd24-427e-b5db-497905c50cf9"
  setCommentary(turn, "6cc38fa0-e76c-41dd-a1e7-d823eba10d1c", "provider-turn-side")
  for (const item of side.items) item.sessionId = sideId
  mirrorTranscript(side)

  navigation.sessions.push(structuredClone(side.session))
  navigation.panes.push({ ...navigation.panes[0], id: sideId, resourceId: sideId })
  navigation.eventCursor++
  pages.set("/v1/sessions/" + sideId, side)
  pages.set("/v1/sessions/" + sideId + "/queue", [])
}

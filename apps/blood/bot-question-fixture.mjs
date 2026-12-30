import { botSetup } from "./bot-home-fixture.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { mirrorTranscript } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { permissionId, questionId, replaceQuestion } from "./question-server.mjs"

const later = "2026-11-10T12:35:56.000Z"

export async function botQuestionServer(t, options = {}) {
  const sample = botSetup()
  const { routes, session, conversation } = sample
  const { root, home, pages, requests } = await managedServer(t, { routes })
  sample.register(pages)
  const { navigation, page, path } = await registerSession(sample, pages, root)
  const prefix = "/v1/sessions/" + session.id
  pages.delete(prefix + "/conversation")
  routes["GET " + prefix + "/conversation?limit=32"] = () => ({ status: 200, body: conversation })

  if (options.archived) Object.assign(sample.bot, { isArchived: true, archivedAt: later })
  waitingSession(sample, page, options.approval)
  const sync = () => syncTranscript(sample, page)
  sync()

  const { bodies, post } = answerRoute(routes, prefix, page.pendingQuestion.questionId, options)
  const writes = () => requests.filter((request) => !request.startsWith("GET "))
  const queue = pages.get(prefix + "/queue")
  return {
    root,
    home,
    pages,
    routes,
    sample,
    requests,
    page,
    bodies,
    navigation,
    path,
    prefix,
    post,
    queue,
    writes,
    sync
  }
}

function answerRoute(routes, prefix, request, options) {
  const bodies = []
  const post = "POST " + prefix + "/questions/" + encodeURIComponent(request) + "/answer"
  routes[post] = (body) => {
    bodies.push(body)
    return options.response ?? { status: 202, body: { questionId: request, outcome: body.outcome } }
  }
  return { bodies, post }
}

function waitingSession({ session, conversation }, page, approval) {
  const { text } = conversation.messages[0]
  Object.assign(session, {
    title: "Fern",
    createdBy: "user",
    sidebarState: "waitingForUser",
    sidebarStateChangedAt: later,
    updatedAt: later,
    latestAttentionSequence: 0,
    lastSeenAttentionSequence: 0,
    unreadCount: 0,
    hasUnreadError: false,
    actionRequired: true,
    actionRequiredKind: approval ? "approval" : "question",
    pendingPlanApproval: false,
    latestBotMessage: { text, attachmentNames: [] },
    usage: {}
  })
  Object.assign(page, {
    session: structuredClone(session),
    items: transcriptItems(session),
    hasMore: false,
    nextAfter: "after:2",
    setupActivities: [],
    backgroundTasks: [],
    pendingPlanApproval: false,
    usage: {}
  })
  const request = approval ? command : layout
  replaceQuestion(page, request(session.serverId))
}

function transcriptItems({ id: sessionId, createdAt }) {
  const base = { sessionId, createdAt, updatedAt: later, isGenerating: false, revision: 1 }
  const prompt = {
    ...base,
    id: "e7592013-5bb7-41ab-b364-cff24950c8a4",
    sequence: 1,
    role: "user",
    text: "Explore the layout.",
    hasDetails: false
  }
  const turn = {
    ...base,
    id: "8dce4508-8579-49aa-9211-382bbe688243",
    sequence: 2,
    role: "assistant",
    turnId: "provider-turn-main",
    startedAt: createdAt,
    endedAt: later,
    hasDetails: true
  }
  addCommentary(turn)
  return [prompt, turn]
}

function addCommentary(turn) {
  const text = "I need your input."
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
    text,
    messageId,
    phase: "commentary",
    textGeneration: field.generation,
    textRevision: field.revision,
    textPosition: 3,
    textResource: { itemId: turn.id, entryKey: "message::" + messageId, fields: [field] }
  })
}

function syncTranscript(sample, page) {
  mirrorTranscript(page)
  const { session: _session, conversation: _copy, promptQueue: _queue, ...transcript } = page
  Object.assign(sample.context, structuredClone(transcript))
  if (!page.pendingQuestion) delete sample.context.pendingQuestion
}

function layout(serverId) {
  return {
    sessionUpdate: "question",
    serverId,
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
  }
}

function command(serverId) {
  return {
    sessionUpdate: "question",
    serverId,
    questionId: permissionId,
    message: "bun test",
    questions: [
      {
        id: "approval",
        header: "Command",
        question: "Allow this command to run?",
        allowsOther: false,
        isApproval: true,
        options: [{ label: "Allow" }, { label: "Allow for session" }, { label: "Deny" }]
      }
    ]
  }
}

import { createdAt, mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"

const tailSize = 8
const pageSize = 16
const transcriptRequest = new RegExp(
  "^GET /v1/sessions/" +
    sessionId +
    "/transcript[?]limit=(1|" +
    pageSize +
    ")(?:&before=([0-9]+))?$"
)
const startTime = Date.parse(createdAt)
const messageIntervalMs = 2000
const answerDurationMs = 1000
const eventsPerMessage = 2

export async function historyServer(t, { count = 54, routes = {}, ...options } = {}) {
  const items = []
  const handlers = historyRoutes(routes, items)
  const server = await managedServer(t, { ...options, routes: handlers })
  const navigation = server.pages.get("/v1/navigation")
  const fixture = { ...server, navigation, items, routes: handlers, refresh }
  const { detail } = server
  let publishedCount = 0

  setSession(fixture, {
    createdBy: "user",
    latestAttentionSequence: 0,
    lastSeenAttentionSequence: 0,
    unreadCount: 0,
    usage: {}
  })
  refresh(count)
  return fixture

  function refresh(additions = 0) {
    appendMessages(items, additions)
    const changes = (items.length - publishedCount) * eventsPerMessage
    publishedCount = items.length
    detail.eventCursor += changes
    navigation.eventCursor += changes

    const updatedAt = items.at(-1)?.updatedAt ?? createdAt
    setSession(fixture, { updatedAt, sidebarStateChangedAt: updatedAt })
    delete detail.nextBefore
    delete detail.nextAfter
    Object.assign(detail, transcriptPage(detail, items, tailSize))
    mirrorTranscript(detail)
    return detail
  }
}

function historyRoutes(routes, items) {
  return new Proxy(routes, {
    get(target, key) {
      if (typeof key !== "string" || key in target) return Reflect.get(target, key)
      const match = transcriptRequest.exec(key)
      if (!match) return undefined
      const limit = Number(match[1])
      const before = match[2] === undefined ? undefined : Number(match[2])
      if (before !== undefined && !Number.isSafeInteger(before)) {
        return () => ({ status: 400, body: { error: "Invalid transcript cursor" } })
      }

      return (_, { detail }) => ({
        status: 200,
        body: transcriptPage(detail, items, limit, before)
      })
    }
  })
}

function transcriptPage(detail, items, limit, before = Infinity) {
  const end = items.findLastIndex((item) => item.sequence < before) + 1
  const start = Math.max(0, end - limit)
  const rows = items.slice(start, end)
  const hasMore = start > 0
  const hasNewer = end > 0 && end < items.length
  return {
    items: rows,
    setupActivities: detail.setupActivities,
    ...(hasMore ? { nextBefore: String(rows[0].sequence) } : {}),
    ...(rows.length ? { nextAfter: "after:" + rows.at(-1).sequence } : {}),
    hasNewer,
    hasMore,
    eventCursor: detail.eventCursor,
    stateUpdates: detail.stateUpdates,
    pendingPlanApproval: detail.pendingPlanApproval,
    backgroundTasks: detail.backgroundTasks,
    usage: detail.session.usage
  }
}

function appendMessages(items, count) {
  if (!Number.isSafeInteger(count) || count < 0) throw new RangeError("Invalid message count")
  for (let remaining = count; remaining > 0; remaining--) {
    const sequence = (items.at(-1)?.sequence ?? -1) + 1
    const assistant = remaining % 2 === 1
    items.push(historyMessage(sequence, assistant))
  }
}

export function historyMessage(sequence, assistant) {
  const suffix = String(sequence + 1).padStart(12, "0")
  const time = startTime + sequence * messageIntervalMs
  const item = {
    id: "2dcbb94b-a36e-40e8-965f-" + suffix,
    sessionId,
    sequence,
    messageId: "8c2656fa-6b30-4b48-b156-" + suffix,
    text: "Message " + (sequence + 1),
    createdAt: new Date(time).toISOString(),
    isGenerating: false,
    hasDetails: false
  }
  if (!assistant) {
    return {
      ...item,
      role: "user",
      updatedAt: item.createdAt,
      revision: 1,
      textResource: textResource(item, 0, 0)
    }
  }

  const endedAt = new Date(time + answerDurationMs).toISOString()
  const textRevision = sequence * eventsPerMessage + 1
  const textGeneration = 1
  return {
    ...item,
    role: "assistant",
    updatedAt: endedAt,
    revision: 3,
    turnId: "5560d9af-3535-4dcd-8789-" + suffix,
    startedAt: item.createdAt,
    endedAt,
    stopReason: "end_turn",
    phase: "final",
    textGeneration,
    textRevision,
    textPosition: textRevision,
    textResource: textResource(item, textRevision, textGeneration)
  }
}

function textResource({ id, messageId, text }, revision, generation) {
  const field = {
    name: "text",
    encoding: "text",
    sizeBytes: text.length * 2,
    pageCount: 1,
    revision,
    generation
  }
  return { itemId: id, entryKey: "message::" + messageId, fields: [field] }
}

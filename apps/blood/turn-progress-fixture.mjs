import { createdAt, mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { startTurn } from "./queue-fixture.mjs"

const commentary = "I’m checking how the sidebar changes between light and dark mode."
const answer = "Aurora’s sidebar is pale gray in light mode and charcoal in dark mode."
const toolCallId = "read-sidebar-theme"
const eventIntervalMs = 1000

export async function progressServer(t, options = {}) {
  const routes = { ...options.routes }
  const server = await managedServer(t, { routes })
  const page = { navigation: server.pages.get("/v1/navigation"), detail: server.detail }
  const startedAt = options.startedAt ?? createdAt
  const assistant = startAuroraTurn(page, startedAt)
  const counts = { details: 0 }
  const path = "/v1/sessions/" + sessionId + "/transcript/" + assistant.id + "/details"
  let entries = []

  routes["GET " + path + "?after=latest"] = () => {
    counts.details++
    const body = {
      itemId: assistant.id,
      revision: assistant.revision,
      eventCursor: page.detail.eventCursor,
      entries
    }
    if (options.details) return options.details(structuredClone(body))
    return { status: 200, body }
  }

  function nextRevision() {
    page.navigation.eventCursor++
    assistant.revision++
    page.detail.eventCursor++
    return page.detail.eventCursor
  }

  function advance(stage) {
    if (!["tool", "commentary", "final", "settled"].includes(stage))
      throw new RangeError("Unknown turn stage")

    const settled = stage === "settled"
    entries = progressEntries(stage, assistant.id, entries, nextRevision)
    if (settled) nextRevision()
    publishTurn(page, assistant, entries.at(-1).payload, settled)
    return page.detail
  }

  advance(options.stage ?? "tool")
  return { ...server, advance, counts }
}

function startAuroraTurn(page, startedAt) {
  startTurn(page)
  const { navigation, detail } = page
  navigation.projects[0].name = "Aurora"
  navigation.workspaces[0].name = "Theme Switcher"
  navigation.panes[0].title = "Sidebar colors"
  setSession(page, {
    title: navigation.panes[0].title,
    harnessAccountId: undefined,
    agentSessionId: "aurora-theme",
    latestAttentionSequence: 0,
    lastSeenAttentionSequence: 0,
    unreadCount: 0,
    usage: {}
  })

  const [prompt, assistant] = detail.items
  detail.usage = {}
  prompt.text = "How does Aurora’s sidebar change when I switch themes?"
  prompt.createdAt = startedAt
  prompt.updatedAt = startedAt
  prompt.textResource = textResource(prompt.id, prompt.messageId, prompt.text, 0, 0)
  assistant.createdAt = startedAt
  assistant.startedAt = startedAt
  assistant.hasDetails = true
  return assistant
}

function progressEntries(stage, itemId, previous, nextRevision) {
  let [tool, note, final] = previous
  if (stage === "tool") return [readEntry(itemId, "in_progress", nextRevision(), tool?.position)]

  if (tool?.payload.status !== "completed")
    tool = readEntry(itemId, "completed", nextRevision(), tool?.position)
  if (!note || stage === "commentary")
    note = messageEntry(itemId, "commentary", nextRevision(), note?.position)
  if (stage === "commentary") return [tool, note]

  const generation = stage === "settled" ? 1 : 0
  final = messageEntry(itemId, "final", nextRevision(), final?.position, generation)
  return [tool, note, final]
}

function readEntry(chatItemId, status, revision, position = revision) {
  const verb = status === "in_progress" ? "Reading" : "Read"
  const payload = {
    sessionUpdate: "tool_call",
    chatItemId,
    toolCallId,
    kind: "read",
    title: verb + " SidebarTheme.swift",
    status,
    isSnapshot: true,
    statePosition: position,
    stateRevision: revision
  }
  return { key: "tool:" + toolCallId, position, revision, payload }
}

function messageEntry(chatItemId, phase, revision, position = revision, generation = 0) {
  const text = phase === "commentary" ? commentary : answer
  const messageId = "aurora-" + phase
  const detailResource = textResource(chatItemId, messageId, text, revision, generation)
  const payload = {
    sessionUpdate: "agent_message_patch",
    chatItemId,
    messageId,
    phase,
    text,
    offset: 0,
    totalLength: text.length,
    generation,
    statePosition: position,
    stateRevision: revision,
    detailResource
  }
  if (generation > 0) payload.attachments = []
  return { key: detailResource.entryKey, position, revision, payload }
}

function textResource(itemId, messageId, text, revision, generation) {
  const field = {
    name: "text",
    encoding: "text",
    sizeBytes: text.length * 2,
    pageCount: 1,
    revision,
    generation
  }
  return { itemId, entryKey: "message::" + messageId, fields: [field] }
}

function publishTurn(page, assistant, last, settled) {
  const { startedAt } = assistant
  const elapsed = (assistant.revision - 1) * eventIntervalMs
  const updatedAt = new Date(Date.parse(startedAt) + elapsed).toISOString()
  const final = last.phase === "final" ? last : undefined
  Object.assign(assistant, {
    updatedAt,
    isGenerating: !settled,
    endedAt: settled ? updatedAt : undefined,
    stopReason: settled ? "end_turn" : undefined,
    phase: final?.phase,
    messageId: final?.messageId,
    text: final?.text ?? "",
    textResource: final?.detailResource,
    textGeneration: final?.generation,
    textPosition: final?.statePosition,
    textRevision: final?.stateRevision
  })
  setSession(page, {
    updatedAt,
    sidebarState: settled ? "idle" : "inProgress",
    sidebarStateChangedAt: settled ? updatedAt : startedAt,
    workingStartedAt: settled ? undefined : startedAt
  })
  mirrorTranscript(page.detail)
}

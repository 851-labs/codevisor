import { sessionId } from "./delivery-fixture.mjs"
import { historyServer } from "./history-fixture.mjs"

const taskId = "design-thread"
const original = "Read the theme changes and summarize the contrast checks."
const findings =
  "The **Aurora** sidebar passes both appearances. The icon uses the same tint as the label."
const label = "Verify sidebar colors"

export function agentCall(position = 1, toolCallId = "design-review", fields) {
  const revision = position + 1
  const key = "tool:" + toolCallId
  const payload = {
    sessionUpdate: "tool_call",
    toolCallId,
    statePosition: position,
    stateRevision: revision,
    isSnapshot: true,
    kind: "agent",
    title: "Agent: " + label,
    rawInput: { prompt: original, description: label },
    status: "completed",
    _meta: { codevisorSubagent: { taskId } },
    ...fields
  }
  return { key, position, revision, payload }
}

export function agentMessage(item, position, parent, text = actionText()) {
  const revision = position + 1
  const messageId = "line-" + position
  const key = "message:" + parent + ":" + messageId
  const field = {
    name: "text",
    encoding: "text",
    generation: 0,
    revision,
    sizeBytes: text.length * 2,
    pageCount: 1
  }
  const payload = {
    sessionUpdate: "agent_message_patch",
    parentToolCallId: parent,
    chatItemId: item.id,
    messageId,
    detailResource: { itemId: item.id, entryKey: key, fields: [field] },
    statePosition: position,
    stateRevision: revision,
    text,
    generation: 0,
    totalLength: text.length,
    offset: 0
  }
  return { key, position, revision, payload }
}

function actionText() {
  return "I’m comparing the light and dark color tokens."
}

export function installThread(server, item, entries) {
  item.hasDetails = true
  const key = "GET /v1/sessions/" + sessionId + "/transcript/" + item.id + "/details?after=latest"
  server.routes[key] = () => ({
    status: 200,
    body: {
      itemId: item.id,
      revision: item.revision,
      eventCursor: server.detail.eventCursor,
      entries
    }
  })
  return key
}

export async function agentFixture(t, options = {}) {
  const server = await historyServer(t, { count: options.count ?? 2 })
  const item = server.items[options.index ?? server.items.length - 1]
  const parent = "design-review"
  const child = "colors-review"
  const entries = [
    agentCall(),
    agentMessage(item, 2, parent),
    agentCall(3, "read_theme", {
      kind: "read",
      title: "Read Theme.swift",
      parentToolCallId: parent,
      _meta: undefined,
      rawInput: { path: "Theme.swift" }
    }),
    agentCall(4, child, {
      parentToolCallId: parent,
      title: "Agent: Measure contrast",
      rawInput: { prompt: "Check the text on both backgrounds." },
      _meta: { codevisorSubagent: { taskId: "verification-1" } }
    }),
    agentMessage(item, 5, child, "Both samples passed the contrast check."),
    agentMessage(item, 6, parent, findings)
  ]
  item.text = "I checked the sidebar colors and updated the highlight."
  item.textResource.fields[0].sizeBytes = item.text.length * 2
  const details = installThread(server, item, entries)
  server.refresh()
  return { ...server, item, entries, details, parent, child, original, findings, label }
}

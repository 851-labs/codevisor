import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"

import { createdAt, later, mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { fetch as loopbackFetch } from "./mac/loopback.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { validId } from "./records.mjs"

const sessionPath = "/v1/sessions/" + sessionId
const queuePath = sessionPath + "/queue"
const promptRoute = "POST " + sessionPath + "/prompt"

export async function queuedServer(t, options = {}) {
  const { items = [], routes = {}, ...settings } = options
  const server = await managedServer(t, { ...settings, routes })
  const { pages, requests, prompts } = server
  const navigation = pages.get("/v1/navigation")
  const fixture = { ...server, navigation, routes, queue: pages.get(queuePath) }
  startTurn(fixture)

  for (const [index, item] of items.entries()) addItem(fixture, seed(item, index))
  mirrorQueue(fixture)
  if (routes["GET " + queuePath]) pages.delete(queuePath)
  routes["PATCH " + queuePath] ??= (body) => reorder(fixture, body)

  function respond(reply) {
    routes[promptRoute] = (body, context) => {
      prompts.push(body)
      return reply(body, context)
    }
  }
  respond(routes[promptRoute] ?? ((body) => enqueue(fixture, body)))
  const writes = () => requests.filter((request) => !request.startsWith("GET "))

  async function write(method, suffix, body) {
    const url = "http://127.0.0.1:" + server.record.port + queuePath + suffix
    const response = await loopbackFetch(url, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: t.signal
    })
    if (method === "DELETE") {
      assert.equal(response.status, 204)
      assert.equal(response.body, null)
      return undefined
    }
    assert.equal(response.status, 200)
    return response.json()
  }

  return { ...fixture, respond, writes, write }
}

export async function discoverSteering(server, client, account = "private-account") {
  server.pages.set("/v1/capabilities", {
    harnesses: [
      {
        harness: {
          id: "codex",
          enabled: true,
          readiness: { state: "ready" },
          auth: { activeAccountId: account }
        },
        configOptions: server.detail.stateUpdates[0].configOptions,
        supportsSteering: true
      }
    ]
  })
  await client.open("@models-refresh")
  let result
  for (let i = 0; i < 500; i++) {
    result = await client.open("@models")
    if (!result.waiting) break
    await setImmediate()
  }
  assert.ok(result.ok && !result.waiting)
  return client.open(sessionId)
}

export function startTurn({ navigation, detail }) {
  setSession(
    { navigation, detail },
    {
      createdBy: "user",
      sidebarState: "inProgress",
      sidebarStateChangedAt: createdAt,
      workingStartedAt: createdAt
    }
  )
  const [prompt, answer] = detail.items
  prompt.id = "e7592013-5bb7-41ab-b364-cff24950c8a4"
  prompt.messageId = "3a787d72-1068-47a7-8b99-638b773c6b00"
  prompt.text = "Review the changes."
  Object.assign(answer, {
    id: "1a53c958-5294-4bd1-a112-7854b6929154",
    turnId: "provider-turn-main",
    messageId: "msg-final",
    startedAt: createdAt,
    isGenerating: true,
    text: "I found"
  })
  detail.eventCursor = navigation.eventCursor
  detail.nextAfter = "after:" + answer.sequence
  mirrorTranscript(detail)
}

function seed(value, index) {
  const item = typeof value === "string" ? { text: value } : structuredClone(value)
  const id = item.id ?? "00000000-0000-4000-8000-" + String(index + 1).padStart(12, "0")
  const time = item.createdAt ?? later
  return { ...item, id, sessionId, createdAt: time, updatedAt: item.updatedAt ?? time }
}

function addItem(server, item) {
  const { queue, routes } = server
  const { id } = item
  if (!validId(id) || typeof item.text !== "string") throw new Error("Invalid queue item")
  if (queue.some((row) => row.id.toLowerCase() === id.toLowerCase()))
    throw new Error("Duplicate queue item")
  queue.push(item)

  const path = queuePath + "/" + id
  function current(change) {
    return (body) => {
      const index = queue.findIndex((row) => row.id === id)
      if (index < 0) return { status: 404, body: {} }
      return change(index, body)
    }
  }
  routes["PATCH " + path] ??= current((index, body) => edit(server, queue[index], body))
  routes["DELETE " + path] ??= current((index) => remove(server, index, { status: 204 }))
  routes["POST " + path + "/send-now"] ??= current((index) =>
    remove(server, index, receipt(200, id, "steered"))
  )
}

function enqueue(server, body) {
  if (!validId(body?.messageId) || typeof body.text !== "string") return { status: 400, body: {} }
  const { messageId: id, text, attachments } = body
  const item = { id, sessionId, text, createdAt: later, updatedAt: later }
  if (attachments?.length) item.attachments = structuredClone(attachments)
  addItem(server, item)
  publish(server)
  return receipt(202, id, "queued")
}

function receipt(status, queueItemId, delivered) {
  return { status, body: { accepted: true, sessionId, queueItemId, delivered } }
}

function reorder(server, body) {
  const ids = body?.queueItemIds
  if (!Array.isArray(ids) || !ids.every(validId)) return { status: 400, body: {} }
  const { queue } = server
  const rows = new Map(queue.map((item) => [item.id, item]))
  const steered = queue.filter((item) => item.steered).map((item) => item.id)
  const order = new Set([...steered, ...ids, ...rows.keys()])

  const ordered = Array.from(order, (id) => rows.get(id)).filter(Boolean)
  queue.splice(0, queue.length, ...ordered)
  publish(server)
  return { status: 200, body: queue }
}

function edit(server, item, body) {
  if (typeof body?.text !== "string") return { status: 400, body: {} }
  item.text = body.text
  if (body.attachments?.length) item.attachments = body.attachments
  else if (body.attachments !== undefined) delete item.attachments
  item.updatedAt = new Date(Date.parse(item.updatedAt) + 1).toISOString()
  publish(server)
  return { status: 200, body: item }
}

function remove(server, index, reply) {
  server.queue.splice(index, 1)
  publish(server)
  return reply
}

function mirrorQueue({ queue, detail }) {
  detail.promptQueue = structuredClone(queue.filter((item) => !item.steered))
}

function publish(server) {
  mirrorQueue(server)
  server.detail.eventCursor++
  server.navigation.eventCursor++
}

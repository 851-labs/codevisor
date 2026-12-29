import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { sessionId } from "./delivery-fixture.mjs"
import { addSide } from "./launch-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { selectModel } from "./model-selection.mjs"
import { worktree } from "./worktree.mjs"

async function transport(t, { create, send } = {}) {
  const routes = {}
  const server = await localServer(t, { routes })
  const { pages } = server
  const nav = pages.get("/v1/navigation")
  routes["GET /v1/events/cursor"] = () => ({ status: 200, body: { cursor: nav.eventCursor } })
  const harness = { id: "main", enabled: true, readiness: { state: "ready" } }
  const model = {
    id: "model",
    category: "model",
    currentValue: "fast",
    options: [{ value: "fast" }]
  }
  pages.set("/v1/projects", nav.projects)
  pages.set("/v1/capabilities", { harnesses: [{ harness, configOptions: [model] }] })
  const sessions = []
  const prompts = []
  routes["POST /v1/sessions"] = (body) => {
    sessions.push(body)
    const { response, page } = addSide(nav, body)
    const path = "/v1/sessions/" + body.id
    pages.set(path, page)
    pages.set(path + "/queue", [])
    routes["POST " + path + "/prompt"] = (prompt) => {
      prompts.push(prompt)
      return (
        send?.(prompt, prompts.length) ?? {
          status: 202,
          body: {
            accepted: true,
            sessionId: body.id,
            queueItemId: prompt.messageId,
            delivered: "queued"
          }
        }
      )
    }
    return create?.(body) ?? { status: 201, body: response.session }
  }

  const client = await worktree(server.root, { live: true })
  t.after(() => client.close())
  const selection = { harness: harness.id, model: "fast" }
  await selectModel({ worktree: true, ...selection }, { navigation: client.snapshot }, client.open)
  const choice = { ...selection, project: "project", workspace: "workspace" }
  const scoped = await selectScoped(client, choice)
  assert.equal(scoped.catalog[0].configured, "fast")
  const path = join(server.root, "note.txt")
  await writeFile(path, "local fixture")
  const selected = await client.files.stage(path)
  const request = {
    ...choice,
    run_location: "sideChat",
    effort: "",
    files: [selected.id],
    text: "Follow a side thread",
    ticket: client.snapshot.launch,
    retry: false
  }
  return { client, nav, sessions, prompts, server, request }
}

async function selectScoped(client, choice) {
  const route = "@parameters:" + JSON.stringify(choice)
  let result = await client.open(route)
  while (result.waiting) {
    await setImmediate()
    result = await client.open(route)
  }
  return result
}

test("a lost HTTP creation reply recovers one side chat in an existing named workspace", async (t) => {
  const { client, nav, sessions, prompts, server, request } = await transport(t, {
    create: () => ({ disconnect: true })
  })
  const main = await client.open(sessionId)
  const original = structuredClone(nav.workspaces)
  const first = await client.start(request)
  assert.equal(first.delivery, "unknown")
  assert.equal(server.files.length, 0)
  const reply = await client.start({ ...request, retry: true })
  assert.equal(reply.delivery, "accepted")
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].workspaceId, "workspace")
  assert.equal(sessions[0].deferAgentSession, true)
  assert.equal(sessions[0].createdBy, "user")
  assert.equal(reply.side.id, sessions[0].id)
  assert.equal((await client.open(reply.side.id)).route, sessions[0].id)
  assert.equal((await client.open(sessionId)).route, main.route)
  assert.deepEqual(nav.workspaces, original)
  assert.deepEqual(server.prompts, [])
  assert.equal(server.files.length, 1)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].messageId, request.ticket)
  assert.equal(prompts[0].attachments[0].fileId, server.files[0].record.id)
})

async function discover(client) {
  const signal = AbortSignal.timeout(5000)
  let result = await client.open("@sidebar")
  while (result.waiting) {
    await setImmediate(undefined, { signal })
    result = await client.open("@sidebar")
  }
  assert.equal(result.ok, true)
  return result.sidebar?.flatMap((row) => row.added_tabs ?? []) ?? []
}

test(
  "a missing creation receipt only reserves the matching side chat during discovery",
  { timeout: 15_000 },
  async (t) => {
    const { client, nav, request, sessions, prompts } = await transport(t, {
      create: () => ({ disconnect: true })
    })
    const first = await client.start(request)
    assert.equal(first.delivery, "unknown")
    const [pending] = sessions
    assert.deepEqual(await discover(client), [])
    await assert.rejects(client.open(pending.id), /Unknown workspace tab/)
    const id = "df66bfb8-38ef-48cd-8689-e9c37321ac3c"
    addSide(nav, { ...pending, id, title: "Other client" })
    const added = await discover(client)
    assert.deepEqual(
      added.map((row) => row.id),
      [id]
    )
    await assert.rejects(client.open(pending.id), /Unknown workspace tab/)
    const retry = await client.start({ ...request, retry: true })
    assert.equal(retry.delivery, "accepted")
    assert.equal(retry.side.id, pending.id)
    assert.deepEqual(await discover(client), [])
    assert.equal(sessions.length, 1)
    assert.equal(prompts.length, 1)
  }
)

function expired(prompt) {
  const id = prompt.attachments[0].fileId
  return { status: 422, body: { error: "Unknown attachment file: " + id } }
}

async function rejectedOpening(t) {
  const fixture = await transport(t, {
    send(prompt, attempt) {
      return attempt === 1 ? expired(prompt) : undefined
    }
  })
  const reply = await fixture.client.start(fixture.request)
  assert.equal(reply.delivery, "blocked")
  assert.equal(fixture.prompts.length, 1)
  return { ...fixture, session: reply.side.id }
}

test("an explicit first-attempt rejection allows uploading the retained file again", async (t) => {
  const { client, request, server, prompts, session } = await rejectedOpening(t)
  const page = await client.open(session)
  assert.equal(page.ticket, request.ticket)
  assert.equal(server.files.length, 1)
  assert.equal(await client.submit({ ...request, session }), "accepted")
  assert.equal(server.files.length, 2)
  assert.equal(prompts[1].attachments[0].fileId, server.files[1].record.id)
  assert.notEqual(prompts[1].clientActionId, prompts[0].clientActionId)
  assert.equal(prompts[1].messageId, prompts[0].messageId)
})

test("an empty side chat loses its retained opening ticket when an agent connects", async (t) => {
  const { client, nav, server, session, prompts } = await rejectedOpening(t)
  const detail = server.pages.get("/v1/sessions/" + session)
  const summary = nav.sessions.find((row) => row.id === session)
  assert.equal(summary.agentSessionId, "")

  summary.agentSessionId = "side-thread"
  detail.session = structuredClone(summary)
  nav.eventCursor++
  detail.eventCursor++

  const reopened = await client.open(session)
  assert.equal(reopened.route, session)
  assert.deepEqual(reopened.lines, [])
  assert.equal(reopened.ticket, undefined)
  assert.equal(prompts.length, 1)
})

test("a rejected retry cannot replace an upload after the original acceptance was uncertain", async (t) => {
  const { client, request, server, prompts } = await transport(t, {
    send: (prompt, n) => {
      if (n === 1) return { disconnect: true }
      return n === 2 ? expired(prompt) : undefined
    }
  })
  const reply = await client.start(request)
  assert.equal(reply.delivery, "unknown")
  const retry = { ...request, session: reply.side.id, retry: true }
  assert.equal(await client.submit(retry), "unknown")
  assert.equal(await client.submit(retry), "accepted")
  assert.equal(server.files.length, 1)
  assert.deepEqual(prompts, [prompts[0], prompts[0], prompts[0]])
})

import assert from "node:assert/strict"
import test from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { cloneOffice, notesUrl } from "./remote-clone-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"

function post(f, op, fields = {}) {
  return f.relay("@directory:" + JSON.stringify({ op, ...fields }))
}
async function picker(t) {
  const f = await activeOffice(t)
  const job = cloneOffice(f.data)
  const { directory } = await post(f, "browse")
  const { key } = directory
  const clone = (fields = {}) =>
    post(f, "clone", { key, url: notesUrl, name: "Garden notes", ...fields })
  const action = (ticket, op = "checkClone") => post(f, op, { ticket, key })
  return { f, job, clone, action, key }
}
test(
  "a connected clone stays in its room, reports progress and selects only the verified project",
  mac,
  async (t) => {
    const { f, job, clone, action, key } = await picker(t)
    const start = await clone()
    assert.equal(start.key, key)
    assert.equal(start.clone_status.phase, "running")
    const ticket = start.clone_status.ticket
    assert.notEqual(ticket, job.id)
    assert.equal((await clone()).ok, false)
    assert.equal((await action(job.id)).ok, false)
    const progress = await action(ticket)
    assert.deepEqual(progress.clone_status, {
      ticket,
      phase: "running",
      stage: "receiving",
      percent: 46
    })
    const final = await action(ticket)
    assert.deepEqual(final.clone_status, { ticket, phase: "complete" })
    assert.equal(final.project_page.selected, job.id)
    assert.deepEqual(final.project_page.projects, f.room.snapshot().projects)
    assert.equal(final.project_page.projects.find((p) => p.id === job.id).git, true)
    assert.equal((await action(ticket)).ok, false)
    assert.deepEqual(job.requests, [
      {
        method: "POST",
        route: "projects/from-git?background=1",
        body: { id: job.id, url: notesUrl, name: "Garden notes" }
      },
      { method: "GET", route: "projects/from-git/" + job.id },
      { method: "GET", route: "projects/from-git/" + job.id }
    ])
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.pair.errors, [])
  }
)
test(
  "closing and reopening the connected picker discovers an unfinished clone and cancels its own job once",
  mac,
  async (t) => {
    const { f, job, clone, action, key } = await picker(t)
    const { ticket } = (await clone()).clone_status
    assert.equal((await post(f, "close", { key })).ok, true)
    const reopened = await post(f, "browse")
    assert.deepEqual(reopened.clone_status, { ticket, phase: "checking" })
    assert.equal((await action(ticket, "stopClone")).ok, false)
    const current = reopened.directory.key
    const result = await post(f, "stopClone", { key: current, ticket })
    assert.deepEqual(result.clone_status, { ticket, phase: "cancelled" })
    assert.equal((await post(f, "stopClone", { key: current, ticket })).ok, false)
    assert.deepEqual(
      job.requests.map((x) => x.method),
      ["POST", "DELETE", "GET"]
    )
    assert.equal(f.room.snapshot().projects.length, 1)
    assert.deepEqual(f.local, [])
  }
)
test(
  "an uncertain remote start is checked by its existing identity and never resubmitted",
  mac,
  async (t) => {
    const { job, clone, action } = await picker(t)
    job.submitted = { status: 503, value: { reason: "Unavailable" } }
    const start = await clone()
    assert.equal(start.clone_status.phase, "checking")
    assert.equal((await clone()).ok, false)
    const ticket = start.clone_status.ticket
    assert.equal((await action(ticket)).clone_status.phase, "running")
    assert.equal((await action(ticket)).clone_status.phase, "complete")
    assert.deepEqual(
      job.requests.map((x) => x.method),
      ["POST", "GET", "GET"]
    )
  }
)
test("only reviewed remote clone URLs, names and ticket fields are accepted", mac, async (t) => {
  const { job, clone } = await picker(t)
  for (const fields of [
    { url: "file:///repo" },
    { url: "https://a:b@git.example/drawings/notes" },
    { url: "https://git.example/o/r?key=example" },
    { name: "../repo" }
  ]) {
    const result = await clone(fields)
    assert.equal(result.clone_status.reason, "invalid_url")
    assert.ok(!JSON.stringify(result).includes(fields.url ?? fields.name))
  }
  assert.equal((await clone({ id: "other" })).ok, false)
  assert.deepEqual(job.requests, [])
  job.refused = {
    status: 422,
    value: { code: "auth_failed", path: "/private/notes", message: "provider secret" }
  }
  assert.deepEqual((await clone()).clone_status.reason, "auth_failed")
  assert.equal(job.requests.length, 1)
})
test(
  "remote clone progress rejects changed accounts and tickets from other connections",
  mac,
  async (t) => {
    const { f, job, clone, action } = await picker(t)
    const second = await picker(t)
    const { ticket } = (await clone()).clone_status
    assert.equal((await second.action(ticket, "stopClone")).ok, false)
    assert.deepEqual(second.job.requests, [])
    f.account.userId = "different"
    assert.equal((await action(ticket, "stopClone")).ok, false)
    assert.equal((await action(ticket)).ok, false)
    assert.deepEqual(
      job.requests.map((x) => x.method),
      ["POST"]
    )
    assert.deepEqual(f.local, [])
  }
)
test(
  "a different repository, substituted receipt or symlink never becomes selectable after a remote clone",
  mac,
  async (t) => {
    for (const patch of [
      (job) => job.site.links.add(job.path),
      (job) => (job.receipt = (p) => ({ ...p, name: "other" })),
      (job) => (job.receipt = (p) => ({ ...p, repoKey: "git.example/foreign/path" })),
      (job) => (job.receipt = (p) => ({ ...p, id: "replacement" }))
    ]) {
      const { f, job, clone, action } = await picker(t)
      const { ticket } = (await clone()).clone_status
      job.progress = false
      patch(job)
      const reply = await action(ticket)
      assert.equal(reply.clone_status.phase, "checking")
      assert.equal(reply.project_page, undefined)
      assert.equal(f.room.snapshot().projects.length, 1)
      assert.equal((await clone()).ok, false)
      assert.equal(job.requests.length, 2)
    }
  }
)
test("remote clone transport only admits background creates and specific status and cancel requests", () => {
  const id = "613faa2b-ae45-4605-81b5-bcee6027b418"
  const detail = "projects/from-git/" + id
  for (const [route, method] of [
    ["projects/from-git?background=1", "POST"],
    [detail, "GET"],
    [detail, "DELETE"]
  ]) {
    assert.equal(remoteRoute(route, method, false, true), true)
    assert.equal(remoteRoute(route, method, true, true), false)
    assert.equal(remoteRoute(route, method, false), false)
  }
  for (const route of [
    "projects/from-git",
    "projects/from-git?background=true",
    detail + "/",
    detail + "?deleteFiles=true",
    "projects/from-git/latest",
    "projects/from-git/" + id.toUpperCase()
  ]) {
    for (const method of ["GET", "POST", "PUT", "DELETE"])
      assert.equal(remoteRoute(route, method, false, true), false)
  }
})

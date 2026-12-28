import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { createdAt } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const url = "https://git.example/org/tree.git"
const repoKey = "git.example/org/tree"
const prefix = "/v1/projects/from-git"
const rejected = { route: "@add-project", ok: false }

async function setup(t, live = true) {
  const calls = []
  const job = {}
  const routes = {
    ["POST " + prefix + "?background=1"]: (body) => {
      calls.push({ op: "post", body })
      const cloneId = body.id
      const path = prefix + "/" + cloneId
      routes["GET " + path] = () => {
        calls.push({ op: "poll" })
        return (
          job.status ?? {
            status: 202,
            body: { cloneId, progress: { stage: "receiving", percent: 63, detail: "secret" } }
          }
        )
      }
      routes["DELETE " + path] = () => {
        calls.push({ op: "cancel" })
        return job.stop ?? { status: 204 }
      }
      return job.start ?? { status: 202, body: { cloneId } }
    }
  }
  const f = await localServer(t, { routes })
  const navigation = f.pages.get("/v1/navigation")
  if (live) f.pages.set("/v1/projects/recommendations", [])
  const client = await worktree(f.root, { live })
  t.after(() => client.close())
  const send = (request) => client.addProject("@add-project:" + JSON.stringify(request))
  const open = () => send({ op: "open" })
  const { key } = await open()
  const start = (overrides = {}) => send({ op: "clone", key, url, name: "Tree", ...overrides })
  const check = (ticket, sheet = key) => send({ op: "checkClone", key: sheet, ticket })
  const cancel = (ticket) => send({ op: "stopClone", key, ticket })
  async function destination(id) {
    const folderPath = join(f.root, "tmp", ".codevisor", "repos", "Tree")
    const git = join(folderPath, ".git")
    for (const part of ["objects", "refs"]) await mkdir(join(git, part), { recursive: true })
    for (const part of ["HEAD", "config"]) await writeFile(join(git, part), "")
    const project = {
      id,
      name: "Tree",
      origin: "codevisor",
      createdAt,
      repoKey,
      repoUrl: "git@git.example:org/tree.git",
      locations: [
        {
          id: "place",
          projectId: id,
          folderPath,
          createdAt,
          serverId: "local",
          isGitRepository: true
        }
      ]
    }
    navigation.eventCursor++
    navigation.projects.push(project)
    job.status = { status: 200, body: project }
    return project
  }
  return { f, client, navigation, key, send, open, start, check, cancel, job, calls, destination }
}

test("only the live worktree panel can submit a clone, with the current key and no extra properties", async (t) => {
  const passive = await setup(t, false)
  assert.deepEqual(await passive.start(), rejected)
  assert.deepEqual(await passive.check("guess"), rejected)
  assert.deepEqual(await passive.cancel("guess"), rejected)
  assert.deepEqual(passive.calls, [])
  const { start, calls, check, cancel } = await setup(t)
  for (const patch of [
    { key: "stale" },
    { path: "/" },
    { id: "override" },
    { ticket: "forged" },
    { url: 5 }
  ])
    assert.deepEqual(await start(patch), rejected)
  for (const value of [
    "file:///tmp/x",
    "https://user:password@git.example/tree.git",
    "-o option"
  ]) {
    const invalid = await start({ url: value })
    assert.deepEqual(invalid.clone_status, { phase: "failed", reason: "invalid_url", ticket: "" })
  }
  assert.deepEqual(await check("guess"), rejected)
  assert.deepEqual(await cancel("guess"), rejected)
  assert.deepEqual(calls, [])
})

test("a clone uses a private job ID, exposes bounded progress and installs only a verified local project", async (t) => {
  const { client, start, check, cancel, calls, destination, f } = await setup(t)
  const first = await start({ url: "  " + url + " " })
  const { ticket, phase } = first.clone_status
  const { id } = calls[0].body
  assert.equal(phase, "running")
  assert.notEqual(ticket, id)
  assert.deepEqual(calls, [{ op: "post", body: { id, url, name: "Tree" } }])
  assert.deepEqual(await start(), rejected)
  assert.deepEqual(await cancel(id), rejected)
  assert.deepEqual(await check(id), rejected)
  assert.equal(calls.length, 1)
  const progress = await check(ticket)
  assert.deepEqual(progress.clone_status, { ticket, phase, stage: "receiving", percent: 63 })
  for (const data of [first, progress])
    for (const privateValue of [id, url, f.root, "secret"])
      assert.ok(!JSON.stringify(data).includes(privateValue))
  await destination(id)
  const result = await check(ticket)
  assert.deepEqual(result.clone_status, { phase: "complete", ticket })
  assert.equal(result.project_page.selected, id)
  assert.equal(result.project_page.projects.find((row) => row.id === id).git, true)
  assert.ok(!JSON.stringify(result).includes(f.root))
  const star = await client.star("@project-star:" + JSON.stringify({ id, favorite: true }))
  assert.equal(star.ok, true)
  assert.deepEqual(star.project_stars, [id])
  assert.deepEqual(await check(ticket), rejected)
  assert.deepEqual(await start(), rejected)
  assert.deepEqual(
    calls.map((c) => c.op),
    ["post", "poll", "poll"]
  )
  assert.deepEqual(f.prompts, [])
})

test("a lost clone receipt survives sheet dismissal, resumes with a fresh sheet key and never replays POST", async (t) => {
  const { job, start, check, send, open, calls, key, destination } = await setup(t)
  job.start = { disconnect: true }
  const { ticket, phase } = (await start()).clone_status
  assert.equal(phase, "checking")
  assert.equal((await send({ op: "close", key })).ok, true)
  const resumed = await open()
  assert.notEqual(resumed.key, key)
  assert.deepEqual(resumed.clone_status, { ticket, phase })
  assert.deepEqual(await start({ key: resumed.key }), rejected)
  assert.deepEqual(await check(ticket), rejected)
  await destination(calls[0].body.id)
  const completion = await check(ticket, resumed.key)
  assert.equal(completion.clone_status.phase, "complete")
  assert.deepEqual(
    calls.map((c) => c.op),
    ["post", "poll"]
  )
})

test("a confirmed stop wins only after the server reports cancellation", async (t) => {
  const { start, check, cancel, calls, job } = await setup(t)
  const { ticket } = (await start()).clone_status
  const result = await cancel(ticket)
  assert.equal(result.clone_status.phase, "cancelling")
  job.status = { status: 422, body: { code: "cancelled", message: "private" } }
  const terminal = await check(ticket)
  assert.deepEqual(terminal.clone_status, { phase: "cancelled", ticket })
  assert.deepEqual(await check(ticket), rejected)
  assert.deepEqual(
    calls.map((c) => c.op),
    ["post", "cancel", "poll", "poll"]
  )
})

test("a late clone success can adopt a differently identified project even when cancellation races", async (t) => {
  const { start, cancel, calls, job, destination, navigation } = await setup(t)
  const previous = await destination("3388179b-fdf8-4c66-a36b-39c5abeba91d")
  const { ticket } = (await start()).clone_status
  navigation.eventCursor++
  job.stop = { status: 404, body: { error: "finished" } }
  const done = await cancel(ticket)
  assert.equal(done.project_page.selected, previous.id)
  assert.deepEqual(
    calls.map((c) => c.op),
    ["post", "cancel", "poll"]
  )
})

test("a replaced worktree server cannot supply progress, trigger re-submission or receive a cancellation", async (t) => {
  const { start, check, cancel, calls, f } = await setup(t)
  const { ticket } = (await start()).clone_status
  f.pages.get("/v1/info").machineId = "replacement"
  assert.equal((await check(ticket)).clone_status.phase, "checking")
  assert.equal((await cancel(ticket)).clone_status.phase, "checking")
  assert.deepEqual(await start(), rejected)
  assert.deepEqual(
    calls.map((c) => c.op),
    ["post"]
  )
})

test("redirected, oversized or malformed replies remain uncertain and cannot install a project", async (t) => {
  const { job, start, check, client } = await setup(t)
  const { ticket } = (await start()).clone_status
  const original = structuredClone(client.snapshot.projects)
  for (const response of [
    { status: 307, headers: { Location: "/v1/projects/redirect" }, bytes: Buffer.alloc(0) },
    { status: 202, body: { cloneId: "wrong", padding: "x".repeat(65536) } },
    { status: 200, body: { id: "wrong", padding: "x".repeat(1024 * 1024) } },
    { status: 200, headers: {}, bytes: Buffer.from("not JSON") },
    { status: 404, body: { error: "private" } },
    { status: 202, body: { cloneId: "wrong" } },
    { status: 200, body: { id: "unknown", name: "Tree" } }
  ]) {
    job.status = response
    const result = await check(ticket)
    assert.equal(result.clone_status.phase, "checking")
    assert.equal(result.project_page, undefined)
    assert.deepEqual(client.snapshot.projects, original)
  }
})

import assert from "node:assert/strict"
import { test } from "node:test"

import { selectModel } from "./frame.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const model = { id: "model", category: "model", currentValue: "fast", options: [{ value: "fast" }] }
const harness = { id: "main", enabled: true, readiness: { state: "ready" } }
const setup = "/v1/projects/project/worktree-setups"

async function transport(t, handler) {
  const ids = []
  const routes = {}
  routes["POST " + setup] = (body, context) => {
    assert.deepEqual(Object.keys(body), ["id"])
    const { id } = body
    ids.push(id)
    const missing = "GET " + setup + "/" + id
    routes[missing] = () => ({ status: 404, body: {} })
    const failure = { worktreeId: id, state: "failed", message: "Branch unavailable" }
    return handler({ ids, failure, context, routes, missing })
  }

  const f = await localServer(t, { routes })
  const nav = f.pages.get("/v1/navigation")
  const project = nav.projects[0]
  project.locations[0].isGitRepository = true
  f.pages.set("/v1/projects", nav.projects)
  f.pages.set("/v1/capabilities", { harnesses: [{ harness, configOptions: [model] }] })

  const client = await worktree(f.root, { live: true })
  t.after(() => client.close())
  await selectModel(
    { worktree: true, harness: harness.id, model: "fast" },
    { navigation: client.snapshot },
    client.open
  )
  const request = {
    project: "project",
    run_location: "newWorktree",
    model: "fast",
    harness: harness.id,
    effort: "",
    text: "Isolated launch fixture",
    ticket: client.snapshot.launch,
    retry: false
  }
  return { f, ids, project, request, start: (fields) => client.start({ ...request, ...fields }) }
}

test("a 202 setup failure returns the draft without starting a chat", async (t) => {
  const { start, f, ids } = await transport(t, ({ failure }) => ({ status: 202, body: failure }))
  const reply = await start()
  assert.equal(reply.delivery, "blocked")
  assert.equal(reply.reason, "worktree")
  assert.equal(ids.length, 1)
  assert.equal(f.prompts.length, 0)
})

test("worktree setup requires 202 and an explicit retry checks status before reusing the id", async (t) => {
  let missing = 0
  const job = await transport(t, ({ ids, failure, routes, missing: key }) => {
    routes[key] = () => {
      missing++
      return { status: 404, body: {} }
    }
    return { status: ids.length === 1 ? 200 : 202, body: failure }
  })
  assert.equal((await job.start()).delivery, "unknown")
  assert.equal((await job.start()).ok, false)
  assert.equal(missing, 0)
  assert.equal((await job.start({ retry: true })).delivery, "blocked")
  assert.equal(missing, 1)
  assert.equal(job.ids.length, 2)
  assert.equal(job.ids[0], job.ids[1])
})

test("a lost response is reconciled against the original setup without replaying it", async (t) => {
  let reads = 0
  const job = await transport(t, ({ failure, routes, missing }) => {
    routes[missing] = () => {
      reads++
      return { status: 200, body: failure }
    }
    return { disconnect: true }
  })
  assert.equal((await job.start()).delivery, "unknown")
  assert.equal((await job.start({ retry: true })).delivery, "blocked")
  assert.equal(reads, 1)
  assert.equal(job.ids.length, 1)
})

test("a changing Git base prevents setup before any write", async (t) => {
  const job = await transport(t, assert.fail)
  job.project.worktreeBase = { remote: "origin", branch: "different" }
  assert.equal((await job.start()).delivery, "blocked")
  assert.equal(job.ids.length, 0)
})

test("a replaced machine after setup cannot answer status checks on retry", async (t) => {
  const job = await transport(t, ({ context, failure }) => {
    context.info.machineId = "replacement"
    return { status: 202, body: failure }
  })
  assert.equal((await job.start()).delivery, "unknown")
  assert.equal((await job.start({ retry: true })).delivery, "unknown")
  assert.equal(job.ids.length, 1)
})

import assert from "node:assert/strict"
import { test } from "node:test"

import { chat } from "./delivery-fixture.mjs"
import { gitReview, reviewRoute } from "./git-review.mjs"
import { Inspector } from "./inspector.mjs"
import { openRoute } from "./reader-routes.mjs"
import { projectNavigation } from "./workspaces.mjs"

const revision = "a".repeat(40) + ".." + "b".repeat(40)
const nextRevision = "c".repeat(40) + ".." + "d".repeat(40)

function added(path, lines = 1) {
  return {
    path,
    status: "added",
    oldText: null,
    newText: "line\n".repeat(lines),
    fingerprint: nextRevision
  }
}

function fixture() {
  const repositoryRoot = process.cwd()
  const { navigation } = chat(repositoryRoot)
  const info = { id: "local" }
  const { workspaces, routes } = projectNavigation(info, navigation)
  const inspector = new Inspector(workspaces, routes)
  const root = workspaces[0].home.folder
  const requests = []
  const diffs = []
  const branches = [
    { name: "main", remote: false },
    { name: "origin/main", remote: true }
  ]
  const state = {
    refs: () => Promise.resolve({ branches }),
    diff: () => Promise.resolve({ revision, files: [added("One")] })
  }

  async function get(path) {
    requests.push(path)
    if (path === "navigation") return structuredClone(navigation)
    const [endpoint, query] = path.split("?")
    const params = Object.fromEntries(new URLSearchParams(query))
    assert.equal(params.path, repositoryRoot)
    if (endpoint === "fs/git/refs") return structuredClone(await state.refs())
    assert.equal(endpoint, "fs/git/diff")
    diffs.push(params)
    const { mode, base = "origin/main" } = params
    const header = { mode, repositoryRoot, truncated: false }
    if (mode === "branch") header.base = base
    return { ...header, ...structuredClone(await state.diff()) }
  }

  const open = gitReview(inspector, info, get)
  const read = async (route) => (await open(route)).review
  const tab = (id = 1, mode = "staged") => "review:tab:" + id + ":" + mode + ":" + root
  return { read, open, tab, state, navigation, requests, diffs, branches, root }
}

function delayDiff(state) {
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  state.diff = () => {
    started.resolve()
    return pending.promise
  }
  return { started, pending }
}

function poll(route, { batch, index, page }) {
  return route + ":poll:" + batch + ":" + index + ":" + page
}

test("only canonical tab ids enable polling on review routes", () => {
  for (const mode of ["uncommitted", "staged", "unstaged", "branch", "lastTurn"]) {
    const route = "review:tab:999999999999999:" + mode + ":tree:1234"
    for (const suffix of ["", ":12:0:0", ":poll:12:1:2"]) assert.ok(openRoute(route + suffix))
    assert.equal(reviewRoute(route + ":base:12:0"), mode === "branch")
  }
  for (const id of ["", "0", "01", "-1", "+1", "2.0", "1000000000000000"]) {
    const route = "review:tab:" + id + ":branch:tree:1"
    for (const suffix of ["", ":1:0:0", ":poll:1:0:0", ":base:1:0"])
      assert.ok(!reviewRoute(route + suffix))
  }
  assert.ok(!reviewRoute("review:branch:tree:1:poll:1:0:0"))
  for (const suffix of ["0:0:0", "1:01:0", "1:0:00", "1:0", "1:0:0:0", "1:1000:0", "1:0:100000"]) {
    assert.ok(!reviewRoute("review:tab:1:branch:tree:1:poll:" + suffix))
  }
})

test("the eight most recently used tabs and inspector keep independent batches", async () => {
  const { read, tab, root, diffs } = fixture()
  const inspector = "review:staged:" + root
  const original = await read(inspector)
  const first = await read(tab())
  const second = await read(tab(2))
  await assert.rejects(read(tab(2) + ":" + first.batch + ":0:0"))
  await assert.rejects(read(inspector + ":" + second.batch + ":0:0"))
  for (let id = 3; id <= 8; id++) await read(tab(id))
  assert.deepEqual(await read(tab() + ":" + first.batch + ":0:0"), first)
  await read(tab(9))
  await assert.rejects(read(poll(tab(2), second)))
  assert.deepEqual(await read(inspector + ":" + original.batch + ":0:0"), original)
  assert.deepEqual(await read(tab() + ":" + first.batch + ":0:0"), first)
  assert.equal(diffs.length, 10)
  const fresh = await read(tab())
  assert.ok(fresh.batch > first.batch)
  await assert.rejects(read(poll(tab(), first)))
})

test("polls use tree revisions, follow a moved file and fall back when pages or paths disappear", async () => {
  const { read, open, tab, state, diffs } = fixture()
  const large = added("Selected", 161)
  state.diff = () => ({ revision, files: [added("One"), large] })
  const first = await read(tab())
  const selected = await read(tab() + ":" + first.batch + ":1:1")
  const route = poll(tab(), selected)
  state.diff = () => ({ revision, unchanged: true, files: [] })
  assert.deepEqual(await open(route), {
    route,
    ok: true,
    review: { mode: "staged", batch: first.batch, index: 1, page: 1, unchanged: true }
  })
  assert.deepEqual(diffs.at(-1), { path: process.cwd(), mode: "staged", revision })

  state.diff = () => ({ revision: nextRevision, files: [large, added("One")] })
  const moved = await read(route)
  assert.ok(moved.batch > first.batch)
  assert.deepEqual([moved.index, moved.page, moved.rows[0].after], [0, 1, 161])
  await assert.rejects(read(route))
  state.diff = () => ({ revision, files: [added("One"), added("Selected")] })
  const smaller = await read(poll(tab(), moved))
  assert.equal(diffs.at(-1).revision, nextRevision)
  assert.deepEqual([smaller.index, smaller.page], [1, 0])
  state.diff = () => ({ revision: nextRevision, files: [added("One"), added("Other")] })
  const gone = await read(poll(tab(), smaller))
  assert.deepEqual([gone.index, gone.page], [0, 0])
})

test("empty comparisons poll at zero only and can become populated", async () => {
  const { read, tab, state, requests } = fixture()
  state.diff = () => ({ revision, files: [] })
  const empty = await read(tab())
  const count = requests.length
  await assert.rejects(read(tab() + ":" + empty.batch + ":0:0"))
  await assert.rejects(read(poll(tab(), { ...empty, index: 1 })))
  await assert.rejects(read(poll(tab(), { ...empty, page: 1 })))
  await assert.rejects(read(poll(tab(1, "unstaged"), empty)))
  assert.equal(requests.length, count)
  state.diff = () => ({ revision, files: [], unchanged: true })
  assert.equal((await read(poll(tab(), empty))).unchanged, true)
  state.diff = () => ({ revision: nextRevision, files: [added("New")] })
  assert.equal((await read(poll(tab(), empty))).files[0].path, "New")
})

test("a selected branch belongs only to its tab and owner across refresh and mode switches", async () => {
  const { read, tab, root, diffs, navigation } = fixture()
  const branch = tab(1, "branch")
  const first = await read(branch)
  const picked = await read(branch + ":base:" + first.batch + ":0")
  assert.equal(picked.base, "main")
  assert.ok(picked.batch > first.batch)
  assert.equal((await read(tab(2, "branch"))).base, "origin/main")
  assert.equal((await read("review:branch:" + root)).base, "origin/main")
  assert.equal((await read(branch)).base, "main")
  await read(tab(1, "lastTurn"))
  assert.deepEqual(diffs.at(-1), { path: process.cwd(), mode: "lastTurn" })
  navigation.projects[0].worktreeBase = { remote: "origin", branch: "main" }
  assert.equal((await read(branch)).base, "main")
  navigation.projects[0].createdAt = "2026-04-14T17:10:00.000Z"
  assert.equal((await read(branch)).base, "origin/main")
})

test("invalid explicit choices never read navigation, refs or diffs", async () => {
  const { read, tab, requests, root } = fixture()
  const branch = tab(1, "branch")
  const first = await read(branch)
  const suffix = ":base:" + first.batch + ":0"
  const count = requests.length
  for (const route of [
    branch + ":base:" + first.batch + ":2",
    branch + ":base:" + (first.batch + 1) + ":0",
    tab(2, "branch") + suffix,
    "review:branch:" + root + suffix,
    "review:tab:1:branch:tree:9999" + suffix
  ])
    await assert.rejects(read(route))
  assert.equal(requests.length, count)
  assert.equal((await read(branch + suffix)).base, "main")
})

test("a missing or reclassified override cannot silently change the comparison", async () => {
  const { read, tab, state, branches, diffs } = fixture()
  const branch = tab(1, "branch")
  const first = await read(branch)
  const selected = await read(branch + ":base:" + first.batch + ":0")
  const route = poll(branch, selected)
  const saved = branches.shift()
  await assert.rejects(read(route))
  await assert.rejects(read(branch))
  branches.push({ ...saved, remote: true })
  await assert.rejects(read(route))
  assert.equal(diffs.length, 2)
  branches.pop()
  branches.push(saved)
  state.diff = () => ({ revision, files: [], unchanged: true, base: "origin/main" })
  await assert.rejects(read(route))
  state.diff = () => ({ revision, files: [], unchanged: true })
  assert.equal((await read(route)).unchanged, true)
  assert.deepEqual(diffs.at(-1), { path: process.cwd(), mode: "branch", base: "main", revision })
})

test("malformed polls and failed refreshes leave the original comparison usable", async () => {
  const { read, tab, state } = fixture()
  const branch = tab(1, "branch")
  const first = await read(branch)
  const route = poll(branch, first)
  const unchanged = { revision, files: [], unchanged: true }
  for (const fields of [
    { mode: "unstaged" },
    { repositoryRoot: "/foreign" },
    { base: "main" },
    { revision: nextRevision },
    { truncated: true },
    { files: [added("One")] },
    { files: null },
    { unchanged: "true" },
    { unchanged: false, files: [added("../outside")] }
  ]) {
    state.diff = () => ({ ...unchanged, ...fields })
    await assert.rejects(read(route))
  }
  state.diff = () => {
    throw new Error("temporarily unavailable")
  }
  await assert.rejects(read(route))
  await assert.rejects(read(branch))
  await assert.rejects(read(branch + ":base:" + first.batch + ":0"))
  assert.deepEqual(await read(branch + ":" + first.batch + ":0:0"), first)
  state.diff = () => unchanged
  assert.equal((await read(route)).unchanged, true)
})

test("check ownership before a poll, between refs and diff, and after a late unchanged reply", async () => {
  const { read, tab, state, navigation, diffs, branches } = fixture()
  const branch = tab(1, "branch")
  const first = await read(branch)
  const route = poll(branch, first)
  const workspace = navigation.workspaces[0]
  workspace.isArchived = true
  await assert.rejects(read(route))
  workspace.isArchived = false
  state.refs = () => {
    workspace.isArchived = true
    return { branches }
  }
  await assert.rejects(read(route))
  assert.equal(diffs.length, 1)
  workspace.isArchived = false
  state.refs = () => ({ branches })
  state.diff = () => {
    navigation.checkouts[0].createdAt = "replaced"
    return { revision, unchanged: true, files: [] }
  }
  await assert.rejects(read(route))
  assert.equal(diffs.length, 2)
  await assert.rejects(read(branch + ":" + first.batch + ":0:0"))
})

test("a superseded poll cannot replace a newer mode or disturb a neighboring tab", async () => {
  const { read, tab, state } = fixture()
  const first = await read(tab())
  const { started, pending } = delayDiff(state)
  const late = read(poll(tab(), first))
  await started.promise
  state.diff = () => ({ revision, files: [added("New")] })
  const other = await read(tab(2))
  const route = tab(1, "unstaged")
  const current = await read(route)
  pending.resolve({ revision: nextRevision, files: [added("Late")] })
  await assert.rejects(late)
  assert.deepEqual(await read(route + ":" + current.batch + ":0:0"), current)
  assert.deepEqual(await read(tab(2) + ":" + other.batch + ":0:0"), other)
})

test("failed reads in a new tab do not evict a usable snapshot", async () => {
  const { read, tab, state } = fixture()
  const first = await read(tab())
  for (let id = 2; id <= 8; id++) await read(tab(id))
  state.diff = () => {
    throw new Error("temporarily unavailable")
  }
  await assert.rejects(read(tab(9)))
  assert.deepEqual(await read(tab() + ":" + first.batch + ":0:0"), first)
})

test("changing selection supersedes a late poll and rejects stale coordinates before reading", async () => {
  const { read, tab, state, requests } = fixture()
  state.diff = () => ({ revision, files: [added("One"), added("Two")] })
  const first = await read(tab())
  const { started, pending } = delayDiff(state)
  const route = poll(tab(), first)
  const late = read(route)
  await started.promise
  const current = await read(tab() + ":" + first.batch + ":1:0")
  pending.resolve({ revision, files: [], unchanged: true })
  await assert.rejects(late)
  const count = requests.length
  await assert.rejects(read(route))
  assert.equal(requests.length, count)
  assert.equal((await read(poll(tab(), current))).index, 1)
})

test("a failed refs refresh preserves the batch and a missing default stops the poll before diff", async () => {
  const { read, tab, state, branches, diffs } = fixture()
  const branch = tab(1, "branch")
  const first = await read(branch)
  state.refs = () => {
    throw new Error("temporarily unavailable")
  }
  await assert.rejects(read(branch))
  state.refs = () => ({ branches: branches.slice(0, 1) })
  await assert.rejects(read(poll(branch, first)))
  assert.equal(diffs.length, 1)
  state.refs = () => ({ branches })
  state.diff = () => ({ revision: nextRevision, files: [], truncated: true })
  const next = await read(poll(branch, first))
  assert.deepEqual(next.bases, branches)
  assert.equal(next.truncated, true)
  assert.equal(next.notice, "No changes")
  assert.deepEqual([next.index, next.page], [0, 0])
})

test("a delayed poll remains current while other tabs and the inspector refresh", async () => {
  const { read, tab, state, root } = fixture()
  const first = await read(tab())
  const { started, pending } = delayDiff(state)
  const late = read(poll(tab(), first))
  await started.promise
  state.diff = () => ({ revision, files: [added("Other")] })
  await read(tab(2))
  await read("review:staged:" + root)
  pending.resolve({ revision: nextRevision, files: [added("Current")] })
  const next = await late
  assert.equal(next.files[0].path, "Current")
  assert.ok(next.batch > first.batch)
})

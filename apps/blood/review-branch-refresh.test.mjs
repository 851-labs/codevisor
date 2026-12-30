import assert from "node:assert/strict"
import { test } from "node:test"

import { chat } from "./delivery-fixture.mjs"
import { gitReview } from "./git-review.mjs"
import { Inspector } from "./inspector.mjs"
import { projectNavigation } from "./workspaces.mjs"

const revision = "a".repeat(40) + ".." + "b".repeat(40)
const added = (path, count) => ({
  path,
  status: "added",
  oldText: null,
  newText: "line\n".repeat(count),
  fingerprint: revision
})

function fixture() {
  const repositoryRoot = process.cwd()
  const { navigation } = chat(repositoryRoot)
  const info = { id: "local" }
  const { workspaces, routes } = projectNavigation(info, navigation)
  const inspector = new Inspector(workspaces, routes)
  const root = workspaces[0].home.folder
  const refs = {
    currentBranch: "feature",
    defaultBase: "origin/main",
    branches: [
      { name: "main", remote: false },
      { name: "origin/main", remote: true },
      { name: "origin/next", remote: true }
    ]
  }
  const diffs = []
  const state = { diff: (result) => result, refs: () => Promise.resolve(refs) }
  const open = gitReview(inspector, info, async (path) => {
    if (path === "navigation") return structuredClone(navigation)
    const [endpoint, query] = path.split("?")
    const params = Object.fromEntries(new URLSearchParams(query))
    assert.equal(params.path, repositoryRoot)
    if (endpoint === "fs/git/refs") return structuredClone(await state.refs())
    assert.equal(endpoint, "fs/git/diff")
    diffs.push(params)
    const result = { mode: params.mode, repositoryRoot, revision, truncated: false }
    if (params.mode === "branch") result.base = params.base ?? refs.defaultBase
    if (params.revision === revision) return state.diff({ ...result, unchanged: true, files: [] })
    return state.diff({ ...result, files: [added("A", 1), added("B", 161)] })
  })
  const read = async (route) => (await open(route)).review
  const branch = "review:tab:1:branch:" + root
  const panel = "review:branch:" + root
  const staged = "review:tab:1:staged:" + root
  const pick = (review, index) => read(branch + ":base:" + review.batch + ":" + index)
  const project = navigation.projects[0]
  return { navigation, project, refs, state, open, read, branch, panel, staged, pick, diffs }
}

function poll(route, { batch, index, page }) {
  return route + ":poll:" + batch + ":" + index + ":" + page
}

function timeout() {
  throw new DOMException("Timed out", "TimeoutError")
}

test("the inspector retains its branch picker when no default comparison exists", async () => {
  const { panel, state, refs, read, project } = fixture()
  refs.defaultBase = null
  state.diff = () => {
    throw new Error("Worktree request failed")
  }
  const missing = await read(panel)
  assert.equal(missing.unavailable, true)
  assert.equal(missing.unchanged, undefined)
  assert.deepEqual(missing.bases, refs.branches)
  state.diff = (result) => result
  const explicit = await read(panel + ":base:" + missing.batch + ":0")
  assert.equal(explicit.base, "main")
  assert.equal(explicit.base_override, true)
  project.worktreeBase = { remote: "origin", branch: "release" }
  const saved = await read(panel)
  assert.equal(saved.base, "origin/release")
  assert.equal(saved.base_override, false)
})

test("an automatic base must be filtered and agree with the advertised default", async () => {
  const { branch, read, state, refs } = fixture()
  for (const base of ["main", "HEAD", "unlisted", undefined]) {
    state.diff = (result) => ({ ...result, base })
    await assert.rejects(read(branch))
  }
  state.diff = (result) => result
  refs.branches.push({ name: "secret=hidden", remote: false })
  refs.defaultBase = "secret=hidden"
  await assert.rejects(read(branch))
})

test("choosing Git's default without a project base is still an explicit selection", async () => {
  const { branch, read, refs, pick, diffs } = fixture()
  const selected = await pick(await read(branch), 1)
  refs.defaultBase = "origin/next"
  const next = await read(poll(branch, selected))
  assert.equal(next.base, "origin/main")
  assert.equal(next.base_override, true)
  assert.equal(diffs.at(-1).base, "origin/main")
})

test("choosing the current project base releases the override across modes and later defaults", async () => {
  const { project, read, branch, staged, pick, diffs } = fixture()
  project.worktreeBase = { remote: "origin", branch: "main" }
  const first = await read(branch)
  const explicit = await pick(first, 0)
  const automatic = await pick(explicit, 1)
  await read(staged)
  project.worktreeBase.branch = "next"
  const next = await read(branch)
  assert.equal(diffs.at(-1).base, "origin/next")
  assert.deepEqual(
    [first, explicit, automatic, next].map((r) => r.base_override),
    [false, true, false, false]
  )
  assert.equal(next.base, "origin/next")
})

test("a project change never clears an explicit selection until the user chooses that default", async () => {
  const { project, read, branch, pick, refs } = fixture()
  const explicit = await pick(await read(branch), 2)
  project.worktreeBase = { remote: "origin", branch: "next" }
  refs.currentBranch = "another"
  const refreshed = await read(poll(branch, explicit))
  assert.equal(refreshed.base, "origin/next")
  assert.equal(refreshed.base_override, true)
  project.worktreeBase.branch = "main"
  const retained = await read(poll(branch, refreshed))
  assert.equal(retained.base, "origin/next")
  assert.equal(retained.base_override, true)
  const automatic = await pick(retained, 1)
  assert.equal(automatic.base_override, false)
})

test("equal trees refresh HEAD and automatic bases without losing the file or page", async () => {
  const { project, refs, navigation, branch, read, diffs } = fixture()
  const first = await read(branch)
  let current = await read(branch + ":" + first.batch + ":1:1")
  async function refresh(base) {
    const route = poll(branch, current)
    current = await read(route)
    assert.equal(current.base, base)
    assert.equal(current.base_override, false)
    assert.deepEqual([current.index, current.page, current.rows[0].after], [1, 1, 161])
    await assert.rejects(read(route))
  }
  refs.currentBranch = "topic"
  await refresh("origin/main")
  refs.defaultBase = "origin/next"
  refs.branches.splice(1, 1)
  await refresh("origin/next")
  assert.equal(diffs.at(-1).base, undefined)
  refs.branches.push({ name: "origin/main", remote: true })
  project.worktreeBase = { remote: "origin", branch: "main" }
  await refresh("origin/main")
  assert.equal(diffs.at(-1).base, "origin/main")
  delete project.worktreeBase
  await refresh("origin/next")
  navigation.checkouts[0].git = { branch: null, detachedHead: "abc123" }
  refs.currentBranch = null
  await refresh("origin/next")
  navigation.checkouts[0].git.detachedHead = "def456"
  await refresh("origin/next")
  assert.equal((await read(poll(branch, current))).unchanged, true)
})

test("a verified poll timeout returns only retry coordinates and preserves the original batch", async () => {
  const { branch, open, read, state, pick, staged } = fixture()
  const explicit = await pick(await read(branch), 0)
  const selected = await read(branch + ":" + explicit.batch + ":1:1")
  const route = poll(branch, selected)
  state.diff = timeout
  const review = {
    mode: "branch",
    batch: selected.batch,
    index: 1,
    page: 1,
    unchanged: true,
    unavailable: true
  }
  assert.deepEqual(await open(route), { route, ok: true, review })
  await assert.rejects(read(branch))
  await assert.rejects(pick(selected, 1))
  assert.deepEqual(await read(branch + ":" + selected.batch + ":1:1"), selected)
  state.diff = (result) => result
  assert.equal((await read(route)).unchanged, true)
  const other = await read(staged)
  state.diff = () => {
    throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } })
  }
  assert.equal((await read(poll(staged, other))).unavailable, true)
})

test("a transient failure cannot retain a changed comparison or owner", async () => {
  for (const change of [
    ({ navigation }) => (navigation.workspaces[0].isArchived = true),
    ({ navigation }) => (navigation.checkouts[0].createdAt = "replacement"),
    ({ navigation }) => (navigation.checkouts[0].worktreeId = "replacement"),
    ({ navigation }) => (navigation.checkouts[0].git = { branch: "other" }),
    ({ project }) => (project.locations[0].id = "replacement"),
    ({ project }) => (project.createdAt = "replacement"),
    ({ project }) => (project.worktreeBase = { remote: "origin", branch: "next" }),
    ({ refs }) => (refs.currentBranch = "other"),
    ({ refs }) => (refs.defaultBase = "origin/next"),
    ({ refs }) => refs.branches.splice(1, 1)
  ]) {
    const context = fixture()
    const { branch, read, state } = context
    const route = poll(branch, await read(branch))
    state.diff = () => {
      change(context)
      timeout()
    }
    await assert.rejects(read(route))
  }
})

test("an interrupted refs poll needs a fresh verification before reporting unavailable", async () => {
  const { branch, read, state, refs, diffs } = fixture()
  const route = poll(branch, await read(branch))
  state.refs = timeout
  await assert.rejects(read(route))
  state.refs = () => {
    state.refs = () => refs
    timeout()
  }
  assert.equal((await read(route)).unavailable, true)
  assert.equal(diffs.length, 1)
  assert.equal((await read(route)).unchanged, true)
})

test("a timeout superseded during verification cannot revive its tab", async () => {
  const { branch, staged, read, state, refs } = fixture()
  const route = poll(branch, await read(branch))
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  state.diff = () => {
    state.refs = () => {
      started.resolve()
      return pending.promise
    }
    timeout()
  }
  const late = read(route)
  await started.promise
  state.diff = (result) => result
  const next = await read(staged)
  pending.resolve(refs)
  await assert.rejects(late)
  assert.equal((await read(poll(staged, next))).unchanged, true)
})

test("missing, ambiguous or invalid bases and malformed results cannot qualify for retry", async () => {
  const { refs, project, branch, read, state, diffs } = fixture()
  const route = poll(branch, await read(branch))
  for (const base of [null, "missing", "../bad", "HEAD"]) {
    refs.defaultBase = base
    await assert.rejects(read(route))
  }
  refs.defaultBase = "origin/main"
  project.worktreeBase = { remote: "origin", branch: "missing" }
  await assert.rejects(read(route))
  delete project.worktreeBase
  refs.branches.push({ name: "origin/main", remote: false })
  await assert.rejects(read(route))
  refs.branches.pop()
  assert.equal(diffs.length, 1)
  for (const invalid of [null, {}, { unchanged: true }, { status: 503 }]) {
    state.diff = () => invalid
    await assert.rejects(read(route))
  }
  for (const error of [
    new SyntaxError(),
    new DOMException("Closed", "AbortError"),
    new Error("unknown_base")
  ]) {
    state.diff = () => {
      throw error
    }
    await assert.rejects(read(route))
  }
})

import assert from "node:assert/strict"
import { test } from "node:test"

import { reviewRoute } from "./git-review.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const revision = "a".repeat(40) + ".." + "b".repeat(40)

function edit(path = "App.swift", overrides = {}) {
  return {
    path,
    status: "modified",
    oldText: "a\nb\nc\n",
    newText: "a\nd\nc\n",
    fingerprint: revision,
    ...overrides
  }
}

async function fixture(t, mode = "uncommitted", access = "interactive") {
  const routes = {}
  const server = await managedServer(t, { routes })
  const client = await managedClient(server.home, access)
  t.after(() => client.close())
  const result = { repositoryRoot: server.root, mode, files: [edit()], truncated: false, revision }
  if (mode === "branch") {
    result.base = "origin/main"
    server.pages.set("/v1/fs/git/refs", {
      currentBranch: "feature",
      defaultBase: result.base,
      branches: [
        { name: "main", remote: false },
        { name: "origin/main", remote: true }
      ]
    })
  }
  const key = "GET /v1/fs/git/diff?" + new URLSearchParams({ path: server.root, mode })
  routes[key] = () => ({ status: 200, body: result })
  const route = "review:" + mode + ":" + client.snapshot.workspaces[0].home.folder
  const get = async (id = route) => (await client.open(id)).review
  return { ...server, get, route, result, key, routes }
}

for (const mode of ["uncommitted", "staged", "unstaged", "branch", "lastTurn"])
  test("review " + mode + " projects only the checkout's numbered hunks", async (t) => {
    const { get, requests, key, route } = await fixture(t, mode)
    assert.ok(reviewRoute(route))
    const review = await get()
    assert.equal(review.mode, mode)
    assert.equal(review.base, mode === "branch" ? "origin/main" : "")
    assert.deepEqual(review.rows, [
      { kind: "context", before: 1, after: 1, text: "a" },
      { kind: "removed", before: 2, after: 0, text: "b" },
      { kind: "added", before: 0, after: 2, text: "d" },
      { kind: "context", before: 3, after: 3, text: "c" }
    ])
    assert.equal(requests.filter((x) => x === key).length, 1)
    assert.ok(requests.every((x) => x.startsWith("GET ")))
  })

test("read-only sessions never request a Git snapshot", async (t) => {
  const { get, requests } = await fixture(t, "staged", "read-only")
  await assert.rejects(get())
  assert.ok(!requests.some((x) => x.includes("fs/git")))
})

test("reviewing renamed, added, deleted and omitted files reuses the snapshot", async (t) => {
  const { get, result, route, requests, key } = await fixture(t)
  result.files = [
    edit("One", { status: "renamed", oldPath: "Old", oldText: "same", newText: "same" }),
    edit("Two", { status: "added", oldText: null, newText: "hello" }),
    edit("Three", { status: "deleted", newText: null, oldText: "old\n" }),
    edit("Four", { oldText: null, newText: null, omitted: "binary" }),
    edit("Five", { oldText: null, newText: null, omitted: "tooLarge" })
  ]
  const first = await get()
  const file = (i) => get(route + ":" + first.batch + ":" + i + ":0")
  assert.equal(first.notice, "No text changes")
  assert.equal(first.files[0].old_path, "Old")
  assert.deepEqual((await file(1)).rows, [
    { kind: "added", text: "hello", before: 0, after: 1 },
    { kind: "note", text: "No newline at end of file" }
  ])
  assert.deepEqual((await file(2)).rows, [{ kind: "removed", text: "old", before: 1, after: 0 }])
  assert.equal((await file(3)).notice, "Binary file")
  assert.equal((await file(4)).notice, "Too large to preview")
  await assert.rejects(file(5))
  assert.equal(requests.filter((x) => x === key).length, 1)
})

test("review protects empty and truncated results", async (t) => {
  const { get, result } = await fixture(t)
  result.files = []
  assert.equal((await get()).notice, "No changes")
  result.files = [edit()]
  result.truncated = true
  assert.equal((await get()).truncated, true)
})

test("separated hunks keep exact source offsets, context and final newline changes", async (t) => {
  const { get, result } = await fixture(t)
  const body = "keep\n".repeat(15)
  result.files = [
    edit("A", { oldText: body + "old\n" + body + "end", newText: body + "new\n" + body + "end\n" })
  ]
  const { rows } = await get()
  assert.equal(rows[0].before, 13)
  assert.equal(rows.filter((r) => r.kind === "gap").length, 1)
  assert.deepEqual(rows.at(-1), { kind: "added", text: "end", before: 0, after: 32 })
  assert.equal(rows.at(-2).kind, "note")
})

test("paging through a large change keeps continuity and invalidates on refresh", async (t) => {
  const { get, result, route } = await fixture(t)
  const line = "📘".repeat(360) + "\n"
  result.files = [edit("A", { status: "added", oldText: null, newText: line.repeat(700) })]
  const first = await get()
  let next = 1
  const path = route + ":" + first.batch + ":0:"
  for (let i = 0; i < first.pages; i++) {
    const page = await get(path + i)
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 1024 * 1024)
    for (const row of page.rows) assert.equal(row.after, next++)
  }
  assert.equal(next, 701)
  await assert.rejects(get(path + first.pages))
  await get()
  await assert.rejects(get(path + 1))
})

test("review refuses a replaced checkout before returning a late result", async (t) => {
  const { get, routes, key, result } = await fixture(t)
  routes[key] = (_, { navigation }) => {
    navigation.checkouts[0].createdAt = "changed"
    return { status: 200, body: result }
  }
  await assert.rejects(get())
})

test("review refuses a cached file after its workspace is archived", async (t) => {
  const { get, pages, route } = await fixture(t)
  const first = await get()
  pages.get("/v1/navigation").workspaces[0].isArchived = true
  await assert.rejects(get(route + ":" + first.batch + ":0:0"))
})

test("review only accepts registered root handles and known comparisons", async (t) => {
  const { get, requests } = await fixture(t)
  for (const route of [
    "review:staged:tree:345",
    "review:staged:file:1",
    "review:unknown:tree:1",
    "review:staged:tree:1:0:0:0",
    "review:branch:tree:1?base=other"
  ]) {
    if (!route.endsWith(":345")) assert.equal(reviewRoute(route), false)
    await assert.rejects(get(route))
  }
  assert.ok(!requests.some((x) => x.includes("fs/git")))
})

test("review rejects foreign roots, misattributed or ambiguous file changes", async (t) => {
  const { get, result } = await fixture(t)
  const original = { ...result }
  for (const mutation of [
    { repositoryRoot: "/other" },
    { mode: "lastTurn" },
    { revision: "unknown" },
    { unchanged: true },
    { files: [edit(), edit()] },
    { files: [edit("/absolute")] },
    { files: [edit("../other")] },
    { files: [edit("a/../b")] },
    { files: [edit("a\u202eb")] },
    { files: [edit("a", { status: "renamed" })] },
    { files: [edit("a", { status: "added" })] },
    { files: [edit("a", { omitted: "binary" })] }
  ]) {
    Object.assign(result, original, { unchanged: false }, mutation)
    await assert.rejects(get())
  }
})

test("selecting a local review base uses only the advertised name and counts the changed lines", async (t) => {
  const { routes, key, get, route, result, requests } = await fixture(t, "branch")
  const first = await get()
  assert.deepEqual(
    first.bases.map((ref) => ref.name),
    ["main", "origin/main"]
  )
  assert.deepEqual([first.added, first.removed], [1, 1])
  const pick = route + ":base:" + first.batch + ":0"
  assert.ok(reviewRoute(pick))
  const target = key + "&base=main"
  routes[target] = () => ({ status: 200, body: { ...result, base: "main" } })
  const next = await get(pick)
  assert.equal(next.base, "main")
  assert.equal(next.files[0].fingerprint, revision)
  assert.equal(requests.filter((x) => x === target).length, 1)
  await assert.rejects(get(pick))
  assert.ok(requests.every((x) => x.startsWith("GET ")))
})

test("a missing default comparison still offers the checkout's local branches", async (t) => {
  const { routes, key, get, route, result } = await fixture(t, "branch")
  routes[key] = () => ({ status: 400, body: { code: "unknown_base" } })
  const first = await get()
  assert.equal(first.unavailable, true)
  assert.deepEqual(first.files, [])
  routes[key + "&base=main"] = () => ({ status: 200, body: { ...result, base: "main" } })
  assert.equal((await get(route + ":base:" + first.batch + ":0")).base, "main")
})

test("base selection rejects a branch that disappeared or changed from local to remote", async (t) => {
  const { get, pages, route, requests } = await fixture(t, "branch")
  const first = await get()
  pages.get("/v1/fs/git/refs").branches[0].remote = true
  await assert.rejects(get(route + ":base:" + first.batch + ":0"))
  const next = await get()
  pages.get("/v1/fs/git/refs").branches.shift()
  await assert.rejects(get(route + ":base:" + next.batch + ":0"))
  assert.equal(requests.filter((x) => x.includes("&base=")).length, 0)
})

test("base selection ignores ambiguous and malformed choices and refuses an unrelated comparison", async (t) => {
  const { get, pages, routes, key, route, result } = await fixture(t, "branch")
  const list = pages.get("/v1/fs/git/refs").branches
  list.push(
    ...["main", "-unknown", "/bad", "a/../b", "line\nbreak", "HEAD"].map((name) => ({
      name,
      remote: true
    }))
  )
  const first = await get()
  assert.deepEqual(first.bases, [{ name: "origin/main", remote: true }])
  assert.ok(!reviewRoute(route + ":base:1:other"))
  await assert.rejects(get(route + ":base:" + first.batch + ":1"))
  routes[key + "&base=origin%2Fmain"] = () => ({ status: 200, body: { ...result, base: "other" } })
  await assert.rejects(get(route + ":base:" + first.batch + ":0"))
})

test("branch review follows the selected project's saved base", async (t) => {
  const { get, pages, routes, key, result } = await fixture(t, "branch")
  pages.get("/v1/navigation").projects[0].worktreeBase = { remote: "origin", branch: "release" }
  const expected = key + "&base=origin%2Frelease"
  routes[expected] = () => ({ status: 200, body: { ...result, base: "origin/release" } })
  assert.equal((await get()).base, "origin/release")
})

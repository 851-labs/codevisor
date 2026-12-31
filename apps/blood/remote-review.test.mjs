import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"

import { reviewRoute } from "./git-review.mjs"
import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"
import { exampleTree } from "./remote-tree-fixture.mjs"

const revision = "a".repeat(40) + ".." + "b".repeat(40)
const folder = "@folder:" + randomUUID()

async function office(t) {
  const f = await activeOffice(t)
  const files = exampleTree(f.data)
  const home = f.room.snapshot().workspaces[0].home
  assert.equal(home.git_folder, true)
  const root = home.folder
  const changed = {}
  const calls = []
  const get = f.data.get
  f.data.get = async (route) => {
    if (!route.startsWith("fs/git/")) return get(route)
    const [endpoint, query] = route.split("?")
    const params = Object.fromEntries(new URLSearchParams(query))
    assert.equal(params.path, files.root)
    calls.push({ endpoint, ...params })
    if (endpoint === "fs/git/refs") {
      return {
        currentBranch: "topic",
        defaultBase: "origin/main",
        branches: [
          { name: "main", remote: false },
          { name: "origin/main", remote: true }
        ]
      }
    }
    assert.equal(endpoint, "fs/git/diff")
    const header = { mode: params.mode, repositoryRoot: params.path, truncated: false, revision }
    if (params.mode === "branch") header.base = params.base ?? "origin/main"
    if (params.revision === revision) return { ...header, files: [], unchanged: true }
    const file = {
      path: "Sources/hello.ts",
      status: "added",
      oldText: null,
      newText: files.text,
      fingerprint: revision
    }
    changed.race?.()
    return { ...header, files: [file] }
  }
  const tab = (mode, id = 1) => "review:tab:" + id + ":" + mode + ":" + root
  return { ...f, root, calls, tab, files, changed }
}

test(
  "Changes tabs read all five comparisons on a verified remote checkout and poll only that machine",
  mac,
  async (t) => {
    const f = await office(t)
    const first = await f.relay(f.tab("branch"))
    assert.equal(first.ok, true)
    assert.equal(first.review.base, "origin/main")
    assert.equal(first.review.files[0].path, "Sources/hello.ts")
    assert.ok(JSON.stringify(first.review).includes("Hello from Upstairs"))
    assert.doesNotMatch(JSON.stringify(first.review), /\/srv\/a studio/)
    for (const mode of ["staged", "unstaged", "lastTurn", "uncommitted"]) {
      const page = await f.relay(f.tab(mode, 2))
      assert.equal(page.ok, true)
      assert.equal(page.review.mode, mode)
    }
    const poll = await f.relay(f.tab("branch") + ":poll:" + first.review.batch + ":0:0")
    assert.equal(poll.review.unchanged, true)
    assert.equal(f.calls.at(-1).revision, revision)
    const update = await f.relay(f.tab("branch") + ":base:" + first.review.batch + ":0")
    assert.equal(update.review.base, "main")
    assert.equal(f.calls.at(-1).base, "main")
    assert.equal(f.data.log.length, 2)
    assert.deepEqual(f.local, [])
  }
)

test(
  "a Changes route must refer to the issuing room and the root of a Git project",
  mac,
  async (t) => {
    const f = await office(t)
    const page = await f.relay(f.root)
    const nested = page.entries[0].id
    for (const key of [folder, nested, "tree:1"]) {
      assert.equal((await f.relay("review:tab:1:branch:" + key)).ok, false)
    }
    f.nav.projects[0].locations[0].isGitRepository = false
    assert.equal((await f.relay(f.tab("branch"))).ok, false)
    assert.deepEqual(f.calls, [])
  }
)

test("a reassignment while a diff is in flight discards all rows", mac, async (t) => {
  const f = await office(t)
  f.changed.race = () => {
    f.nav.checkouts[0].path = "/different"
  }
  const page = await f.relay(f.tab("staged"))
  assert.equal(page.ok, false)
  assert.equal(page.review, undefined)
  assert.equal(f.calls.length, 1)
})

test("the remote comparison transport rejects unknown modes, noncanonical paths and invalid branches", () => {
  const prefix = "fs/git/diff?path=%2Fworkspace&mode="
  const refs = "fs/git/refs?path=%2Fworkspace"
  const valid = prefix + "branch&base=origin%2Fmain&revision=" + revision
  assert.ok(remoteRoute(refs, "GET"))
  assert.ok(remoteRoute(valid, "GET"))
  for (const path of [
    prefix + "stash",
    prefix + "branch&base=..",
    prefix + "staged&base=main",
    prefix + "staged&mode=branch",
    prefix + "staged&revision=other",
    refs + "&target=main",
    refs + "%2F..%2Fother"
  ])
    assert.equal(remoteRoute(path, "GET"), false)
  assert.equal(remoteRoute(valid, "POST"), false)
  assert.equal(reviewRoute("review:branch:" + folder), false)
  assert.equal(reviewRoute("review:tab:2:branch:" + folder), true)
  assert.equal(reviewRoute("review:tab:2:branch:" + folder + "x"), false)
})

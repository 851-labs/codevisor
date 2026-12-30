import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { localSession } from "./mac/session.mjs"

const artwork = {
  aliases: { fileNames: {}, fileExtensions: {} },
  icons: {},
  harnesses: [],
  artwork: []
}
const rejected = { route: "@pin", ok: false }
const section = "section:review"

async function fixture(t) {
  const server = await managedServer(t)
  const { home, pages, requests } = server
  const navigation = pages.get("/v1/navigation")
  const [base] = navigation.workspaces
  base.sidebarPosition = "a"
  for (const id of ["test", "draft"]) {
    navigation.workspaces.push({
      ...base,
      sidebarPosition: id,
      id,
      handle: id,
      name: id,
      mainSessionId: null,
      defaultCheckoutId: null
    })
  }
  const timestamp = { wallMs: 2, counter: 0, deviceId: "tablet" }
  const preferences = {
    namespace: "client-preferences",
    entries: [{ key: "sidebar.pinnedWorkspaces", value: [base.id, "test"], timestamp }]
  }
  pages.set("/v1/sync/client-preferences", preferences)
  pages.set("/v1/sync/workspace-sections", {
    namespace: "workspace-sections",
    entries: [
      { key: section, value: { name: "Review", position: "1" }, timestamp },
      { key: "member:draft", value: { section: "review" }, timestamp }
    ]
  })
  async function launch(mode = "interactive") {
    const app = await localSession(home, mode, artwork)
    t.after(() => app.callbacks.close())
    const { navigation: view } = JSON.parse(app.input)
    const { section_revision: revision } = view
    function drop(id, key, action = "assign", anchor = "", rev = revision) {
      return app.callbacks.pin(
        "@pin:" +
          JSON.stringify({ id, pinned: key === "pinned", action, key, anchor, revision: rev })
      )
    }
    function rename(rev) {
      return app.callbacks.section(
        "@section:" +
          JSON.stringify({
            action: "rename",
            key: section,
            workspace: "",
            title: "Ship",
            revision: rev
          })
      )
    }
    return { view, drop, rename }
  }
  t.after(() =>
    assert.deepEqual(
      requests.filter((req) => !req.startsWith("GET ")),
      []
    )
  )
  const profile = join(home, "Library", "Application Support", "Codevisor Blood")
  return { launch, navigation, preferences, profile }
}

describe(
  "local sidebar placements through the installed reader",
  { skip: process.platform === "win32" },
  () => {
    test("anchored pin moves and section transfers survive reconnecting and preserve source preferences", async (t) => {
      const { launch, preferences } = await fixture(t)
      const { view, drop, rename } = await launch()
      assert.deepEqual(view.pinned, ["workspace", "test"])
      const move = await drop("test", "pinned", "before", "workspace")
      assert.deepEqual(move, {
        route: "@pin",
        ok: true,
        key: "test",
        enabled: true,
        pinned: ["test", "workspace"]
      })
      assert.deepEqual((await launch()).view.pinned, move.pinned)
      const transfer = await drop("workspace", section, "before", "draft")
      assert.equal(transfer.ok, true)
      assert.deepEqual(transfer.pinned, ["test"])
      assert.deepEqual(
        transfer.layout.rows.filter((row) => row.section === section).map((row) => row.id),
        ["workspace", "draft"]
      )
      assert.notEqual(transfer.layout.revision, view.section_revision)
      assert.equal((await rename(view.section_revision)).ok, false)
      const changed = await rename(transfer.layout.revision)
      assert.equal(changed.ok, true)
      assert.deepEqual(await drop("draft", "pinned"), rejected)
      assert.equal(
        (await drop("draft", "pinned", "after", "test", changed.layout.revision)).ok,
        true
      )
      const { view: next } = await launch()
      assert.deepEqual(next.pinned, ["test", "draft"])
      assert.equal(next.workspaces.find((row) => row.id === "workspace").section, section)
      assert.equal(next.sections.find((row) => row.key === section).title, "Ship")
      assert.deepEqual(preferences.entries[0].value, ["workspace", "test"])
    })

    test("read-only drags and replaced workspace identities cannot write either local preference", async (t) => {
      const { launch, navigation, profile } = await fixture(t)
      const browse = await launch("read-only")
      assert.deepEqual(await browse.drop("workspace", section), rejected)
      const { drop } = await launch()
      navigation.workspaces[1].createdAt = "2026-05-10T18:00:00.000Z"
      assert.deepEqual(await drop("workspace", "pinned", "after", "test"), rejected)
      assert.deepEqual(await drop("test", section), rejected)
      assert.equal(existsSync(profile), false)
    })

    test("a second client cannot apply a drag based on stale pin membership", async (t) => {
      const { launch } = await fixture(t)
      const active = await launch()
      const stale = await launch()
      const add = await active.drop("draft", "pinned")
      assert.equal(add.ok, true)
      assert.deepEqual(await stale.drop("test", section), rejected)
      const { view } = await launch()
      assert.deepEqual(view.pinned, add.pinned)
      assert.equal(view.section_revision, stale.view.section_revision)
    })
  }
)

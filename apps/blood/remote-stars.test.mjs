import assert from "node:assert/strict"
import test from "node:test"

import { activeOffice, fixture, mac } from "./machine-reader-fixture.mjs"
import { folderOffice } from "./remote-folder-fixture.mjs"

const star = (id, favorite = true) => "@project-star:" + JSON.stringify({ id, favorite })

test(
  "a connected project and No project can be starred and unfavorited without any server mutations",
  mac,
  async (t) => {
    const f = await fixture(t)
    const { machine_page, project_page } = await f.join()
    assert.equal(project_page.can_star_projects, true)
    const relay = (op) => f.next("@peer:" + machine_page.key + ":" + op)
    assert.deepEqual(await relay(star("project")), {
      route: "@project-star",
      ok: true,
      key: "project",
      enabled: true,
      project_stars: ["project"]
    })
    assert.deepEqual((await relay(star(""))).project_stars, ["project", ""])
    assert.deepEqual((await f.join()).project_page.project_stars, ["project", ""])
    assert.deepEqual((await relay(star("project", false))).project_stars, [""])
    assert.deepEqual((await relay(star("", false))).project_stars, [])
    assert.deepEqual((await f.join()).project_page.project_stars, [])
    assert.deepEqual(f.data.log, [])
    assert.deepEqual(f.local, [])
    const saved = f.context.storage("project-stars")().profile
    assert.equal(saved.stars.length, 2)
    for (const row of saved.stars) {
      assert.deepEqual(Object.keys(row).toSorted(), ["favorite", "key"])
      assert.match(row.key, /^[a-f0-9]{64}$/)
    }
  }
)

test(
  "a remote project star stays on its checkouts when another location of the same repository is added",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const site = folderOffice(f.data)
    const source = f.data.nav.projects[0]
    site.git.add(site.garden)
    site.result = (project) => {
      project.repoKey = source.repoKey
      project.repoUrl = source.repoUrl
      project.name = source.name
      return { status: 201, value: project }
    }
    assert.deepEqual((await f.relay(star("project"))).project_stars, ["project"])
    const read = (params) => f.relay("@directory:" + JSON.stringify(params))
    const first = await read({ op: "browse" })
    const second = await read({ op: "go", key: first.directory.key, value: site.garden })
    const added = await read({ op: "use", key: second.directory.key, confirmed: true })
    assert.equal(added.project_page.can_star_projects, true)
    assert.deepEqual(added.project_page.project_stars, ["project"])
    assert.deepEqual((await f.relay(star("garden-1"))).project_stars, ["project", "garden-1"])
    assert.deepEqual((await f.relay(star("project", false))).project_stars, ["garden-1"])
    assert.deepEqual((await f.join()).project_page.project_stars, ["garden-1"])
  }
)

test(
  "replaced checkouts, stale project IDs and a changed account cannot save a connected favorite",
  mac,
  async (t) => {
    const f = await fixture(t)
    const { machine_page } = await f.join()
    const save = (id) => f.next("@peer:" + machine_page.key + ":" + star(id))
    assert.equal((await save("unknown")).ok, false)
    f.data.nav.projects[0].locations[0].id = "new-registration"
    f.data.nav.eventCursor++
    assert.equal((await save("project")).ok, false)
    assert.deepEqual((await f.join()).project_page.project_stars, [])
    f.account.userId = "changed"
    assert.equal((await save("")).ok, false)
    assert.deepEqual(f.context.storage("project-stars")().profile, {})
  }
)

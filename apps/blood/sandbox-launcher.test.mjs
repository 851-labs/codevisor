import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"

import { mac, prepared, choice } from "./machine-reader-fixture.mjs"
import { setup } from "./sandbox-launch-fixture.mjs"
import { validSandboxStart } from "./sandbox-request.mjs"

for (const [provider, empty] of [
  ["apple-container", false],
  ["daytona", false],
  ["daytona", true]
])
  test(
    "explicit setup, check, trust and first chat on " +
      provider +
      (empty ? " without a repository" : ""),
    mac,
    async (t) => {
      const f = await setup(t, provider)
      if (empty) {
        delete f.project.repoUrl
        delete f.project.repoKey
        f.folder.isGitRepository = false
        const remote = f.data.nav.projects[0]
        remote.isScratch = true
        remote.locations[0].isGitRepository = false
        remote.name = "Scratch"
      }
      const offer = await f.select()
      assert.equal(offer.online, true)
      assert.equal(offer.provision, true)
      assert.equal(offer.hosted, provider === "daytona")
      assert.equal(offer.clones, !empty)
      assert.doesNotMatch(
        JSON.stringify(offer),
        /private|provider-account|image|example|source-project/
      )
      assert.deepEqual(f.writes, [])
      assert.equal(f.pair.sockets.length, 0)
      const started = await f.start(offer.key)
      assert.equal(started.sandbox_status, "creating")
      assert.equal(f.writes.length, 1)
      const [{ id, ...body }] = f.writes
      assert.match(id, /^[\da-f-]{36}$/)
      assert.deepEqual(body, {
        profileId: f.profile.id,
        projectId: f.project.id,
        projectName: f.project.name,
        harnessId: "codex",
        ...(!empty && { repoUrl: f.project.repoUrl })
      })
      assert.equal((await f.start(offer.key)).ok, false)
      assert.equal((await f.next("@machines")).sandbox_ticket, started.sandbox_ticket)
      for (const stage of ["bootstrapping", "syncing", "cloning"]) {
        f.studio.boxes[0].state = stage
        const progress = await f.check(started)
        assert.equal(progress.sandbox_status, stage)
        assert.equal(progress.sandbox_ticket, started.sandbox_ticket)
        assert.doesNotMatch(JSON.stringify(progress), /private|device|source-project|example/)
      }
      f.complete()
      const done = await f.check(started)
      assert.equal(done.sandbox_status, "ready")
      assert.equal(done.machine_choices.length, 1)
      assert.equal(f.pair.sockets.length, 0)
      assert.equal((await f.check(started)).ok, false)
      const joined = await f.next("@join:" + done.machine_choices[0].key)
      assert.equal(joined.ok, true)
      const page = joined.machine_page
      assert.equal(page.sandbox_project, "project")
      const peer = await prepared(f.next, page.key)
      const request = {
        ...choice,
        ticket: page.launch,
        effort: "high",
        text: "Confirm setup.",
        files: [],
        retry: false
      }
      const launched = await peer("@launch:" + JSON.stringify(request))
      assert.equal(launched.delivery, "accepted")
      assert.equal(launched.workspace.id, f.studio.item.workspaceId)
      assert.deepEqual(
        f.data.log.map((r) => r.route),
        ["sessions", "sessions/" + launched.workspace.home.id + "/prompt"]
      )
      assert.deepEqual(f.local, [])
      assert.equal(f.writes.length, 1)
    }
  )

test("consent is needed for Cloud profiles and never set from the picker", mac, async (t) => {
  const f = await setup(t)
  f.consent.agreed = false
  const row = await f.select()
  assert.equal(row.reason, "consent")
  assert.equal(row.online, false)
  assert.equal((await f.start(row.key)).ok, false)
  f.consent.agreed = true
  f.consent.statementVersion = 9
  assert.equal((await f.select()).online, false)
  f.consent.userId = "foreign"
  assert.equal((await f.options()).ok, false)
  assert.deepEqual(f.writes, [])
})

test("full, unavailable and missing availability leave setup disabled", mac, async (t) => {
  const f = await setup(t, "apple-container")
  f.consent.agreed = false
  assert.equal((await f.select()).online, true)
  f.available.full = true
  assert.equal((await f.select()).reason, "full")
  f.available.full = false
  f.available.disabledReason = "private diagnostic"
  const unavailable = await f.select()
  assert.equal(unavailable.reason, "unavailable")
  assert.doesNotMatch(JSON.stringify(unavailable), /diagnostic/)
  f.listing.get("sandbox-profiles/availability").profiles = []
  const unknown = await f.select()
  assert.equal(unknown.reason, "unknown")
  assert.equal((await f.start(unknown.key)).ok, false)
  assert.deepEqual(f.writes, [])
})

for (const [name, edit] of [
  [
    "project recreation",
    (f) => {
      f.project.createdAt = "2026-12-03T01:02:03Z"
    }
  ],
  [
    "remote URL",
    (f) => {
      f.project.repoUrl = "https://elsewhere.test/example/repository.git"
    }
  ],
  [
    "project location",
    (f) => {
      f.folder.folderPath = "/other"
    }
  ],
  [
    "duplicate profile",
    (f) => {
      f.listing.get("sandbox-profiles").profiles.push(f.profile)
    }
  ],
  [
    "profile config",
    (f) => {
      f.profile.values.capacity = 32
    }
  ],
  [
    "provider account",
    (f) => {
      f.profile.accountId = "other"
    }
  ],
  [
    "full host",
    (f) => {
      f.available.full = true
    }
  ],
  [
    "user",
    (f) => {
      f.account.userId = "another"
    }
  ],
  [
    "consent",
    (f) => {
      f.consent.agreed = false
    }
  ]
])
  test("revalidates " + name + " immediately before creating", mac, async (t) => {
    const f = await setup(t)
    const row = await f.select()
    edit(f)
    assert.equal((await f.start(row.key)).ok, false)
    assert.equal((await f.start(row.key)).ok, false)
    assert.deepEqual(f.writes, [])
  })

test(
  "discarding the menu and loading a new menu invalidates an earlier selection",
  mac,
  async (t) => {
    const f = await setup(t)
    const before = await f.select()
    const after = await f.select()
    assert.notEqual(before.key, after.key)
    assert.equal((await f.start(before.key)).ok, false)
    const review = await f.select()
    await f.next("@machines")
    assert.equal((await f.start(review.key)).ok, false)
    assert.deepEqual(f.writes, [])
  }
)

test(
  "lost setup receipts reconcile by the original ID and can never start another billed machine",
  mac,
  async (t) => {
    const f = await setup(t)
    f.mode.absent = true
    f.mode.lost = true
    const row = await f.select()
    const unknown = await f.start(row.key)
    assert.equal(unknown.sandbox_status, "unknown")
    assert.equal((await f.start(row.key)).ok, false)
    assert.equal((await f.options()).sandbox_status, "unknown")
    const record = f.create(f.writes[0])
    assert.equal((await f.check(unknown)).sandbox_status, "creating")
    f.complete()
    record.profileId = "another"
    assert.equal((await f.check(unknown)).sandbox_status, "unknown")
    record.profileId = f.profile.id
    const done = await f.check(unknown)
    assert.equal(done.sandbox_status, "ready")
    assert.equal(f.writes.length, 1)
  }
)

test("setup progress never authorizes a replacement machine or profile", mac, async (t) => {
  const f = await setup(t)
  const receipt = await f.start((await f.select()).key)
  f.complete()
  const [item] = f.studio.boxes
  const original = structuredClone(item)
  for (const patch of [
    { id: randomUUID() },
    { createdAt: "2020-02-01T00:00:00Z" },
    { createdOn: "another" },
    { provider: "e2b" },
    { projectId: "other" },
    { repoUrl: undefined },
    { agentId: "bot" }
  ]) {
    f.studio.boxes[0] = { ...original, ...patch }
    const result = await f.check(receipt)
    assert.equal(result.sandbox_status, "unknown")
    assert.equal(result.machine_choices, undefined)
  }
  f.studio.boxes[0] = original
  f.account.userId = "another"
  assert.equal((await f.check(receipt)).sandbox_status, "unknown")
  assert.equal(f.pair.sockets.length, 0)
})

test("server failure clears the pending job without repeating it", mac, async (t) => {
  const f = await setup(t)
  const job = await f.start((await f.select()).key)
  f.studio.boxes[0].state = "failed"
  f.studio.boxes[0].error = "private setup diagnostic"
  const status = await f.check(job)
  assert.equal(status.sandbox_status, "failed")
  assert.doesNotMatch(JSON.stringify(status), /private|diagnostic/)
  assert.equal((await f.check(job)).ok, false)
  assert.equal((await f.select()).online, true)
  assert.equal(f.writes.length, 1)
})

test(
  "the installed writer refuses extra fields, unreviewed operations, wrong scopes and routes",
  mac,
  async (t) => {
    const f = await setup(t)
    let checks = 0
    const validated = async () => {
      checks++
    }
    const request = {
      id: randomUUID(),
      projectId: "project",
      profileId: "profile",
      projectName: "Test"
    }
    assert.equal(validSandboxStart(request), true)
    for (const change of [
      { restoreFrom: "another" },
      { agent: {} },
      { workspaceId: randomUUID() },
      { id: "alias" },
      { projectId: "" },
      { harnessId: "unrecognized" },
      { repoUrl: "https://credential@site.test/user/name" }
    ]) {
      await assert.rejects(
        f.write("POST", "sandboxes", { ...request, ...change }, validated, "sandbox")
      )
    }
    await assert.rejects(f.write("POST", "sandboxes", request, undefined, "sandbox"))
    await assert.rejects(f.write("POST", "sandboxes", request, validated))
    await assert.rejects(f.write("POST", "sandboxes/abc", request, validated, "sandbox"))
    await assert.rejects(f.write("DELETE", "sandboxes", request, validated, "sandbox"))
    assert.equal(checks, 0)
    assert.deepEqual(f.writes, [])
  }
)

for (const provider of ["daytona", "apple-container"]) {
  test(
    "No project prepares an empty sandbox on " + provider + " without registering a local folder",
    mac,
    async (t) => {
      const f = await setup(t, provider)
      f.navigation.projects = []
      const result = await f.next("@sandbox-profiles::")
      assert.equal(result.sandbox_status, "profiles")
      const [profile] = result.machine_choices
      assert.equal(profile.clones, false)
      assert.deepEqual(f.writes, [])
      const job = await f.start(profile.key)
      assert.equal(job.sandbox_status, "creating")
      const [posted] = f.writes
      assert.match(posted.projectId, /^[a-f0-9-]{36}$/)
      assert.notEqual(posted.id, posted.projectId)
      assert.deepEqual(posted, {
        projectId: posted.projectId,
        id: posted.id,
        projectName: "Scratch",
        profileId: f.profile.id
      })
      f.complete()
      const project = f.data.nav.projects[0]
      project.name = "Scratch"
      project.isScratch = true
      project.locations[0].isGitRepository = false
      const done = await f.check(job)
      assert.equal(done.sandbox_status, "ready")
      const joined = await f.next("@join:" + done.machine_choices[0].key)
      assert.equal(joined.ok, true)
      assert.equal(joined.project_page.selected, joined.machine_page.sandbox_project)
      assert.equal(joined.project_page.projects[0].name, "Scratch")
      assert.deepEqual(f.navigation.projects, [])
      assert.deepEqual(f.local, [])
    }
  )
}

test(
  "a rejected provider request retires only its offer and permits fresh selection",
  mac,
  async (t) => {
    const f = await setup(t)
    f.mode.absent = true
    f.mode.status = 403
    const offer = await f.select()
    const result = await f.start(offer.key)
    assert.equal(result.sandbox_status, "failed")
    assert.equal(result.sandbox_ticket, undefined)
    assert.equal((await f.start(offer.key)).ok, false)
    const other = await f.select()
    assert.notEqual(offer.key, other.key)
    assert.equal(f.writes.length, 1)
  }
)

test(
  "a lost response and unavailable progress check keep the original review ticket",
  mac,
  async (t) => {
    const f = await setup(t)
    const offer = await f.select()
    f.mode.absent = true
    f.mode.lost = true
    const boxes = f.studio.boxes
    let count = 0
    const lookup = f.listing.get.bind(f.listing)
    f.listing.get = (path) => {
      if (path === "sandboxes" && ++count === 2) throw new Error("connection interrupted")
      return lookup(path)
    }
    const result = await f.start(offer.key)
    assert.equal(result.sandbox_status, "unknown")
    assert.ok(result.sandbox_ticket)
    assert.equal((await f.start(offer.key)).ok, false)
    f.create(f.writes[0])
    assert.equal(boxes.length, 1)
    assert.equal((await f.check(result)).sandbox_status, "creating")
    assert.equal(f.writes.length, 1)
  }
)

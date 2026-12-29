import assert from "node:assert/strict"
import { test } from "node:test"

import { fixture, loseReply, writes } from "./launch-fixture.mjs"
import { attachments, duringUpload, fileIds, stagedFiles } from "./prompt-fixture.mjs"
import { opening } from "./reader.mjs"

for (const mode of ["local", "managed"]) {
  test(
    "side chat in an existing " + mode + " checkout preserves the workspace and main",
    async (t) => {
      const f = fixture(t, undefined, { side: mode })
      const original = structuredClone(f.nav)
      const [main] = f.nav.sessions
      const [row] = f.view.workspaces
      assert.equal(row.side_project, "project")
      const owner = f.routes.get(main.id)
      const reply = await f.start()
      assert.equal(reply.delivery, "accepted", JSON.stringify(reply))
      assert.equal(reply.key, main.workspaceId)
      assert.equal(reply.side.id, f.session.id)
      assert.equal(reply.side.folder, row.home.folder)
      assert.equal(reply.workspace, undefined)
      assert.equal(f.routes.get(main.id), owner)
      assert.equal(f.routes.get(f.session.id).root, main.cwd)
      assert.deepEqual(writes(f), ["sessions", "sessions/" + f.session.id + "/prompt"])
      const [creation, prompt] = f.log
      assert.deepEqual(creation.body, {
        id: reply.side.id,
        workspaceId: main.workspaceId,
        projectId: "project",
        origin: "codevisor",
        harnessId: "local-1",
        createdBy: "user",
        title: "First draft",
        deferAgentSession: true,
        configSelections: { model: "large", effort: "high" },
        ...(mode === "managed" && { worktreeName: "original" })
      })
      assert.equal(prompt.body.messageId, f.choice.ticket)
      assert.equal(prompt.body.text, f.choice.text)
      assert.equal(prompt.body.delivery, "queue")
      assert.deepEqual(f.inspections, [main.cwd])
      assert.deepEqual(f.nav.workspaces, original.workspaces)
      assert.deepEqual(f.nav.checkouts, original.checkouts)
      assert.deepEqual(f.nav.panes.slice(0, -1), original.panes)
      assert.deepEqual(f.nav.sessions.slice(0, -1), original.sessions)
      assert.deepEqual(await f.start({ retry: true }), reply)
      assert.equal(f.log.length, 2)
    }
  )
}

test("an unprivileged reader has no side chat write path", async (t) => {
  const f = fixture(t, undefined, { side: "local" })
  assert.deepEqual(await opening("@launch:" + JSON.stringify(f.choice)), {
    route: "@launch",
    ok: false
  })
  assert.deepEqual(f.log, [])
})

test("a lost side chat receipt reconciles before sending the original ordered files", async (t) => {
  const files = stagedFiles()
  const f = fixture(t, files, { side: "local" })
  f.create = loseReply
  const send = (extra) => f.start({ files: fileIds, text: "", ...extra })
  const reply = await send()
  assert.equal(reply.delivery, "unknown")
  assert.deepEqual(files.uploads, [])
  const retry = { retry: true }
  assert.equal((await send({ ...retry, workspace: "other" })).ok, false)
  assert.equal((await send({ ...retry, files: fileIds.toReversed() })).ok, false)
  assert.equal((await send({ ...retry, run_location: "projectDirectory" })).ok, false)
  assert.equal((await send(retry)).delivery, "accepted")
  assert.deepEqual(writes(f), ["sessions", "sessions/" + f.session.id + "/prompt"])
  assert.equal(f.log[0].body.title, "New session")
  assert.equal(f.log[1].body.messageId, f.choice.ticket)
  assert.deepEqual(f.log[1].body.attachments, attachments)
  assert.deepEqual(files.uploads, [fileIds])
})

test("disappearance after observing a side chat cannot start another one", async (t) => {
  const f = fixture(t, undefined, { side: "local" })
  f.create = () => {
    f.snapshots.push({ ...f.nav, panes: undefined })
  }
  const failed = await f.start()
  assert.equal(failed.delivery, "unknown")
  f.nav.panes.pop()
  f.nav.sessions.pop()
  f.nav.eventCursor++
  assert.equal((await f.start({ retry: true })).delivery, "blocked")
  assert.deepEqual(writes(f), ["sessions"])
})

for (const [what, mutate] of [
  [
    "main session",
    (f) => {
      f.nav.workspaces[0].mainSessionId = f.session.id
    }
  ],
  [
    "chat pane",
    (f) => {
      f.nav.panes.at(-1).revision++
    }
  ],
  [
    "checkout",
    (f) => {
      f.nav.checkouts[0].retiredAt = "2026-04-13T19:20:01Z"
    }
  ],
  [
    "owner",
    (f) => {
      f.nav.workspaces[0].createdAt = "2026-04-13T19:20:01Z"
    }
  ],
  [
    "account",
    (f) => {
      f.session.harnessAccountId = "other"
    }
  ],
  [
    "managed registration",
    (f) => {
      f.worktree.createdAt = "2026-02-18T19:20:01Z"
    }
  ],
  [
    "branch",
    (f) => {
      f.worktree.branch = "changed"
    }
  ]
]) {
  test("an uncertain creation cannot replay over a changed " + what, async (t) => {
    const f = fixture(t, undefined, { side: "managed" })
    f.models.harnesses[0].harness.auth = { activeAccountId: "original" }
    f.create = loseReply
    assert.equal((await f.start()).delivery, "unknown")
    mutate(f)
    const retry = await f.start({ retry: true })
    assert.equal(retry.delivery, "blocked")
    assert.ok(retry.next)
    assert.deepEqual(writes(f), ["sessions"])
  })
}

test("a reused checkout during a side upload prevents prompting either session", async (t) => {
  const files = stagedFiles()
  const f = fixture(t, files, { side: "local" })
  const reply = await duringUpload(
    files,
    () => f.start({ files: fileIds }),
    () => {
      f.nav.workspaces[0].mainSessionId = f.session.id
    }
  )
  assert.equal(reply.delivery, "blocked")
  assert.equal(reply.side, undefined)
  assert.equal(reply.reason, "owner")
  assert.ok(reply.next)
  assert.equal(f.routes.has(f.session.id), false)
  assert.deepEqual(writes(f), ["sessions"])
})

test("side prompt receipt loss retries the exact same action in the new chat", async (t) => {
  const f = fixture(t, undefined, { side: "local" })
  f.prompt = loseReply
  const reply = await f.start()
  assert.equal(reply.delivery, "unknown")
  f.prompt = undefined
  const retry = { ...f.choice, session: reply.side.id, retry: true }
  assert.equal(await f.live.delivery.submit(retry), "accepted")
  assert.deepEqual(f.log[1], f.log[2])
  assert.deepEqual(
    writes(f).filter((name) => name === "sessions"),
    ["sessions"]
  )
})

for (const override of [
  { workspace: "other" },
  { workspace: "" },
  { project: "other" },
  { run_location: "projectDirectory" },
  { run_location: "newWorktree" }
]) {
  test(
    "invalid side chat destination fails before writes " + JSON.stringify(override),
    async (t) => {
      const f = fixture(t, undefined, { side: "local" })
      assert.equal((await f.start(override)).delivery, "blocked")
      assert.deepEqual(f.log, [])
    }
  )
}

test("a moved side chat cannot acknowledge a prompt from the original workspace", async (t) => {
  const f = fixture(t, undefined, { side: "local" })
  f.prompt = loseReply
  const reply = await f.start()
  assert.equal(reply.delivery, "unknown")
  f.page.session = { ...f.session, workspaceId: "moved" }
  f.queue.push({ id: f.choice.ticket, sessionId: reply.side.id, text: f.choice.text })
  const retry = { ...f.choice, session: reply.side.id, retry: true }
  assert.equal(await f.live.delivery.submit(retry), "unknown")
  assert.equal(f.log.length, 2)
  f.page.session = f.session
  assert.equal(await f.live.delivery.submit(retry), "accepted")
  assert.equal(f.log.length, 2)
})

test("side chat creation accounts for new tabs since the picker opened", async (t) => {
  const f = fixture(t, undefined, { side: "local" })
  for (let i = 0; i < 63; i++) {
    const id = "sibling-" + i
    f.nav.panes.push({ ...f.nav.panes[0], id, resourceId: id })
    f.nav.sessions.push({ ...f.nav.sessions[0], id })
  }
  const first = await f.start()
  assert.equal(first.delivery, "accepted")
  const next = await f.start({ ticket: first.next })
  assert.equal(next.delivery, "blocked")
  assert.equal(writes(f).filter((name) => name === "sessions").length, 1)
})

test("a completed setup can predate restoration of the same managed worktree", async (t) => {
  const f = fixture(t, undefined, { side: "managed" })
  f.create = () => {
    Object.assign(f.page.setupActivities[0], { name: "before", branch: "old-branch" })
  }
  assert.equal((await f.start()).delivery, "accepted")
})

test("a side chat receipt must identify a user-created session", async (t) => {
  const f = fixture(t, undefined, { side: "local" })
  f.create = () => {
    delete f.session.createdBy
  }
  const result = await f.start()
  assert.equal(result.delivery, "blocked")
  assert.equal(result.side, undefined)
  assert.deepEqual(writes(f), ["sessions"])
})

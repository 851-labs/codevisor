import assert from "node:assert/strict"
import { test } from "node:test"

import { fixture, loseReply, writes } from "./launch-fixture.mjs"

const active = "Team-42"
const assigned = "Server-17"

for (const { route, options } of [
  { route: "workspaces", options: {} },
  { route: "sessions", options: { side: "local" } }
]) {
  test(route + " rejects an invalid active account before creation", async (t) => {
    const f = fixture(t, undefined, options)
    f.models.harnesses[0].harness.auth = { activeAccountId: "bad/account" }

    const result = await f.start()
    assert.equal(result.delivery, "blocked")
    assert.equal(result.reason, "workspace")
    assert.deepEqual(writes(f), [])
  })

  test(route + " keeps the resolved account across a lost creation reply", async (t) => {
    const f = fixture(t, undefined, options)
    const harness = f.models.harnesses[0].harness
    harness.auth = { accounts: [{ id: active, isActive: true }] }
    f.create = loseReply

    assert.equal((await f.start()).delivery, "unknown")
    assert.deepEqual(writes(f), [route])
    const posted = postedSession(f)
    assert.equal(posted.harnessAccountId, active)

    harness.auth = { activeAccountId: "replacement" }
    assert.equal((await f.start({ retry: true })).delivery, "accepted")
    assert.deepEqual(writes(f), [route, "sessions/" + posted.id + "/prompt"])
  })

  test(route + " binds a prompt retry to the server-selected account", async (t) => {
    const f = fixture(t, undefined, options)
    f.create = ({ session }) => {
      session.harnessAccountId = assigned
    }
    f.prompt = loseReply

    assert.equal((await f.start()).delivery, "unknown")
    const posted = postedSession(f)
    assert.equal(Object.hasOwn(posted, "harnessAccountId"), false)
    assert.deepEqual(writes(f), [route, "sessions/" + posted.id + "/prompt"])

    f.prompt = undefined
    const retry = { ...f.choice, session: posted.id, retry: true }
    f.session.harnessAccountId = "replacement"
    assert.equal(await f.live.delivery.submit(retry), "unknown")
    assert.equal(f.log.length, 2)

    f.session.harnessAccountId = assigned
    assert.equal(await f.live.delivery.submit(retry), "accepted")
    assert.deepEqual(f.log[2], f.log[1])
  })

  for (const [change, received, current] of [
    ["drops", assigned, undefined],
    ["replaces", assigned, "replacement"],
    ["adds", undefined, assigned]
  ]) {
    test(route + " blocks a retry if navigation " + change + " an account", async (t) => {
      const f = fixture(t, undefined, options)
      const before = structuredClone(f.nav)
      f.create = ({ session }) => {
        setAccount(session, received)
        f.snapshots.push(before)
      }

      const delayed = await f.start()
      assert.equal(delayed.delivery, "unknown")
      assert.equal(delayed.reason, "open")

      setAccount(f.session, current)
      f.nav.eventCursor++
      const result = await f.start({ retry: true })
      assert.equal(result.delivery, "blocked")
      assert.equal(f.routes.has(f.session.id), false)
      assert.deepEqual(writes(f), [route])
    })
  }

  test(route + " recovers a server-selected account after a lost creation receipt", async (t) => {
    const f = fixture(t, undefined, options)
    f.create = loseAssignedReceipt

    assert.equal((await f.start()).delivery, "unknown")
    assert.equal(Object.hasOwn(postedSession(f), "harnessAccountId"), false)

    const retry = { retry: true }
    const result = await f.start(retry)
    assert.equal(result.delivery, "accepted")
    assert.deepEqual(await f.start(retry), result)
    assert.deepEqual(writes(f), [route, "sessions/" + f.session.id + "/prompt"])
    assert.equal(f.log[1].body.messageId, f.choice.ticket)
  })

  test(route + " keeps the first account verified during recovery", async (t) => {
    const f = fixture(t, undefined, options)
    f.create = loseAssignedReceipt
    assert.equal((await f.start()).delivery, "unknown")

    f.snapshots.push(structuredClone(f.nav), { ...f.nav, panes: undefined })
    const retry = { retry: true }
    assert.equal((await f.start(retry)).delivery, "unknown")
    assert.deepEqual(writes(f), [route])

    f.session.harnessAccountId = "replacement"
    f.nav.eventCursor++
    const result = await f.start(retry)
    assert.equal(result.delivery, "blocked")
    assert.equal(f.routes.has(f.session.id), false)
    assert.deepEqual(writes(f), [route])
  })
}

for (const [change, account] of [
  ["missing", undefined],
  ["changed", "TEAM-42"]
]) {
  test("side chat creation rejects a " + change + " explicit account", async (t) => {
    const f = fixture(t, undefined, { side: "local" })
    f.models.harnesses[0].harness.auth = { activeAccountId: active }
    f.create = ({ session }) => setAccount(session, account)

    const result = await f.start()
    assert.equal(result.delivery, "blocked")
    assert.equal(result.reason, "workspace")
    assert.equal(result.side, undefined)
    assert.deepEqual(writes(f), ["sessions"])
  })
}

function postedSession(f) {
  const { route, body } = f.log[0]
  return route === "workspaces" ? body.session : body
}

function setAccount(session, account) {
  if (account === undefined) delete session.harnessAccountId
  else session.harnessAccountId = account
}

function loseAssignedReceipt({ session }) {
  session.harnessAccountId = assigned
  loseReply()
}

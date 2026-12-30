import assert from "node:assert/strict"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import {
  action,
  failure,
  finish,
  line,
  mutations,
  page,
  pipe,
  start
} from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const installed = { skip: process.platform !== "darwin" }
const person = "private-account"
const version = 1

async function sandboxes(t, mode = "interactive", userId = person) {
  const server = await managedServer(t)
  server.pages.set("/v1/sandbox-accounts", { accounts: [] })
  server.pages.set("/v1/sandbox-profiles", { profiles: [] })
  server.pages.set("/v1/sandbox-profiles/availability", { profiles: [] })
  server.pages.set("/v1/sandboxes", [])
  server.pages.set("/v1/sandbox-providers", { providers: [], capabilities: [], maximums: {} })
  const calls = []
  const session = { userId, agreed: false, statementVersion: version }
  const cloud = async (operation, fields) => {
    calls.push([operation, fields])
    if (operation === "enableSandboxes") session.agreed = true
    return session.userId ? { ...session } : { userId: null }
  }
  const client = await managedClient(server.home, mode, cloud)
  t.after(() => client.close())
  const open = await pipe(t, client.open)
  const first = await page(open, start("sandboxes"))
  return { first, session, server, calls, open }
}

test(
  "installed sandbox consent requires a confirmed choice and verified Cloud readback",
  installed,
  async (t) => {
    const { first, server, calls, open } = await sandboxes(t)
    assert.doesNotMatch(JSON.stringify(first), /private-account/)
    assert.match(first.note, /keeps your keys and sign-ins/)
    const request = action(first, "Continue")
    assert.equal(request.confirmed, true)
    assert.deepEqual(await open(line({ ...request, confirmed: false })), failure)
    const read = ["sandboxConsent", {}]
    assert.deepEqual(calls, [read])
    const ready = await page(open, request)
    assert.ok(ready.groups.some((group) => group.title === "Profiles"))
    assert.deepEqual(calls, [
      read,
      read,
      ["enableSandboxes", { userId: person, statementVersion: version }],
      read
    ])
    assert.deepEqual(await open(line(request)), failure)
    assert.equal(calls.length, 4)
    assert.deepEqual(mutations(server), [])
  }
)

test(
  "a different Cloud account cannot inherit a confirmed sandbox statement",
  installed,
  async (t) => {
    const { first, server, calls, open, session } = await sandboxes(t)
    const request = action(first, "Continue")
    session.userId = "changed"
    const reply = await finish(open, request)
    assert.equal(reply.ok, false)
    assert.equal(reply.reason, "unconfirmed")
    assert.doesNotMatch(JSON.stringify(reply), /private-account|changed/)
    assert.deepEqual(
      calls.map(([operation]) => operation),
      ["sandboxConsent", "sandboxConsent"]
    )
    assert.deepEqual(mutations(server), [])
  }
)

test(
  "sandbox profiles remain available while signed out or connected read-only",
  installed,
  async (t) => {
    for (const mode of ["interactive", "read-only"]) {
      const { first, server, calls } = await sandboxes(
        t,
        mode,
        mode === "interactive" ? null : person
      )
      assert.ok(first.groups.some((group) => group.title === "Profiles"))
      assert.deepEqual(calls, mode === "interactive" ? [["sandboxConsent", {}]] : [])
      assert.deepEqual(mutations(server), [])
    }
  }
)

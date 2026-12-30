import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId, setSession } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const local = { skip: process.platform === "win32" }
const route = "POST /v1/sessions/" + sessionId + "/read"

async function open(t, mode = "interactive", change = () => {}) {
  const bodies = []
  const server = await managedServer(t, {
    routes: {
      [route](body, fixture) {
        bodies.push(body)
        setSession(fixture, { unreadCount: 0, lastSeenAttentionSequence: 7, sidebarState: "idle" })
        return { status: 200, body: fixture.detail.session }
      }
    }
  })
  const navigation = server.pages.get("/v1/navigation")
  const { detail } = server
  detail.nextAfter = "after:2"
  setSession(
    { navigation, detail },
    {
      latestAttentionSequence: 7,
      lastSeenAttentionSequence: 6,
      unreadCount: 1,
      sidebarState: "unread"
    }
  )
  change({ navigation, detail })
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const tab = client.snapshot.workspaces[0].home
  const page = await client.open(sessionId)
  return { client, tab, page, bodies, navigation, detail, requests: server.requests }
}

test(
  "only the interactive Mac client can match the rendered tail to the sidebar read sequence",
  local,
  async (t) => {
    const { client, tab, page, bodies, requests } = await open(t)
    assert.equal(page.lines.at(-1).position, 2)
    assert.equal(page.read_sequence, 7)
    assert.equal(tab.attention.sequence, 7)
    assert.equal(tab.attention.unread, true)
    assert.ok(requests.every((x) => x.startsWith("GET ")))
    const { ticket } = tab.attention
    const raw = "@attention:" + JSON.stringify({ ticket, action: "read" })
    assert.equal((await client.attention(raw)).ok, true)
    assert.equal((await client.attention(raw)).ok, false)
    assert.deepEqual(bodies, [{ throughSequence: 7 }])
  }
)

test("read-only browsing never supplies a read receipt or writes on opening", local, async (t) => {
  const { tab, page, requests } = await open(t, "read-only")
  assert.equal(page.read_sequence, undefined)
  assert.equal(tab.attention, undefined)
  assert.ok(requests.every((x) => x.startsWith("GET ")))
})

test(
  "a replacement turn invalidates the rendered attention ticket before the write",
  local,
  async (t) => {
    const { client, tab, navigation, detail, bodies } = await open(t)
    const { ticket } = tab.attention
    setSession({ navigation, detail }, { latestAttentionSequence: 8, unreadCount: 2 })
    const raw = "@attention:" + JSON.stringify({ ticket, action: "read" })
    assert.equal((await client.attention(raw)).ok, false)
    assert.deepEqual(bodies, [])
  }
)

test(
  "the interactive sidebar treats attention ahead of the seen sequence as unread without a badge count",
  local,
  async (t) => {
    const { tab, page } = await open(t, "interactive", (f) => setSession(f, { unreadCount: 0 }))
    assert.equal(tab.attention.unread, true)
    assert.equal(page.read_sequence, 7)
  }
)

for (const [name, change] of [
  [
    "a detached session",
    ({ detail }) => {
      detail.session.isDetached = true
    }
  ],
  [
    "hidden navigation",
    ({ navigation }) => {
      navigation.sessions[0].hidden = true
    }
  ],
  [
    "a hidden tail",
    ({ detail }) => {
      detail.items[1].hidden = true
    }
  ],
  [
    "another page",
    ({ detail }) => {
      detail.hasNewer = true
    }
  ],
  [
    "an omitted sequence",
    ({ detail }) => {
      delete detail.session.latestAttentionSequence
    }
  ],
  [
    "an older session snapshot",
    ({ detail }) => {
      detail.session.latestAttentionSequence = 5
    }
  ],
  [
    "an incomplete transcript",
    ({ detail }) => {
      delete detail.nextAfter
    }
  ],
  [
    "a conflicting mirror",
    ({ detail }) => {
      detail.conversation[1].text = "Another response"
    }
  ]
]) {
  test("focused reading withholds a receipt for " + name, local, async (t) => {
    const { page, requests } = await open(t, "interactive", change)
    assert.equal(page.read_sequence, undefined)
    assert.ok(requests.every((x) => x.startsWith("GET ")))
  })
}

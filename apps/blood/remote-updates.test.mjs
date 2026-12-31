import assert from "node:assert/strict"
import { test } from "node:test"

import { serverId } from "./launch-fixture.mjs"
import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { settingsRequests } from "./remote-settings.mjs"
import { remoteUpdateStatus } from "./remote-updates.mjs"
import { action, start, page, finish, line } from "./settings-transport-fixture.mjs"
import { settingsTransport } from "./settings-transport.mjs"
import { computer, upstairsUpdates } from "./update-center-fixture.mjs"

const run = "updates/run"
const check = "harnesses/check-updates"
const valid = { harnessIds: ["claude-code"] }
const combined = { ...valid, serverChannel: "alpha" }

test("remote update operations are limited to explicit channels, installed components and run controls", () => {
  for (const path of [
    "health",
    "sync/harness-readiness",
    run,
    "restart/drain",
    "update?channel=stable",
    "update?channel=alpha&refresh=1"
  ]) {
    assert.equal(remoteUpdateStatus("GET", path), 200)
    assert.equal(remoteUpdateStatus("GET", path, ""), undefined)
  }
  assert.equal(remoteUpdateStatus("POST", check, JSON.stringify(valid)), 200)
  assert.equal(remoteUpdateStatus("POST", run, JSON.stringify(valid)), 202)
  assert.equal(remoteUpdateStatus("POST", run, JSON.stringify(combined)), 202)
  assert.equal(
    remoteUpdateStatus("POST", run, JSON.stringify({ harnessIds: [], serverChannel: "stable" })),
    202
  )
  assert.equal(remoteUpdateStatus("DELETE", run), 200)
})

test("remote update operations reject hidden fields, ambiguous IDs and other routes", () => {
  for (const body of [
    {},
    { harnessIds: [] },
    { harnessIds: [1] },
    { harnessIds: ["code", "CODE"] },
    { harnessIds: [""] },
    { harnessIds: ["code/test"] },
    { harnessIds: Array.from({ length: 257 }, (_, n) => "tool-" + n) },
    { ...combined, serverChannel: "nightly" },
    { ...valid, holdForAppUpdate: true },
    { ...valid, serverChannel: null },
    { ...valid, other: true },
    null,
    42
  ]) {
    for (const path of [check, run])
      assert.equal(remoteUpdateStatus("POST", path, JSON.stringify(body)), undefined)
  }
  for (const [method, path, body] of [
    ["GET", "update"],
    ["GET", "update?channel=alpha&refresh=0"],
    ["GET", "update?channel=stable&channel=alpha"],
    ["GET", "update?channel=stable\n"],
    ["GET", "/health"],
    ["GET", "update/apply"],
    ["DELETE", "restart/drain"],
    ["DELETE", run, "{}"],
    ["PATCH", run, JSON.stringify(valid)],
    ["POST", "update/apply", JSON.stringify(valid)],
    ["POST", check, JSON.stringify(combined)],
    ["POST", run, "{"],
    ["POST", run, '{"harnessIds":["codex"],"harnessIds":["pi"]}'],
    ["POST", run, " ".repeat(65537)],
    ["POST", run, undefined],
    ["POST", undefined, "{}"]
  ])
    assert.equal(remoteUpdateStatus(method, path, body), undefined, path)
})

test("the update transport verifies the machine before a request and after reading the receipt", async () => {
  const steps = []
  let changed = false
  const api = settingsRequests("updates", {
    ready: async () => steps.push("ready"),
    checkMachine: async () => {
      steps.push("info")
      if (changed) throw new Error("Changed")
    },
    signal: new AbortController().signal,
    send: async (path, request) => {
      assert.equal(path, run)
      assert.equal(request.settingsControl, "updates")
      assert.equal(request.method, "POST")
      assert.deepEqual(JSON.parse(request.body), combined)
      steps.push("sent")
      changed = true
      return Response.json({ ok: true }, { status: 202 })
    }
  })
  await assert.rejects(api.write("POST", run, combined, 200))
  assert.deepEqual(steps, [])
  await assert.rejects(api.write("POST", run, combined, 202), /Changed/)
  assert.deepEqual(steps, ["ready", "info", "sent", "info"])
  await assert.rejects(api.write("POST", run, combined, 202), /Changed/)
  assert.equal(steps.filter((x) => x === "sent").length, 1)
})

test("a wrong response status or a malformed receipt cannot be retried by the transport", async () => {
  const codes = [200, 202]
  const api = settingsRequests("updates", {
    ready: async () => {},
    checkMachine: async () => {},
    signal: new AbortController().signal,
    send: async () => new Response("bad receipt", { status: codes.shift() })
  })
  await assert.rejects(api.write("POST", run, combined, 202), /Settings request failed/)
  await assert.rejects(api.write("POST", run, combined, 202))
  assert.equal(codes.length, 0)
})

async function office(t, mode = "interactive") {
  const f = await activeOffice(t)
  const upstairs = upstairsUpdates(f.data, serverId)
  const home = computer("this-mac", "This Mac", [])
  const open = settingsTransport({
    ...f.api,
    record: { port: 0 },
    mode,
    live: mode === "interactive",
    info: home.info,
    checkedRead: (path) => home.get(path),
    refresh: home.refresh,
    connections: () => f.fleet
  })
  return { ...f, home, upstairs, open }
}

test(
  "the installed reader checks, applies and cancels through the selected computer's relay",
  mac,
  async (t) => {
    const { open, home, upstairs, fleet, room } = await office(t)
    assert.deepEqual(fleet.updates(), [room.updates])
    const initial = await page(open, start("updates"))
    assert.deepEqual(
      initial.groups.map((group) => group.title),
      ["This Mac", room.updates.name()]
    )
    assert.equal(upstairs.writes.length, 0)
    assert.equal(
      upstairs.reads.some((path) => path.startsWith("update?")),
      false
    )
    const choices = await page(open, action(initial, "Check for Updates"))
    assert.deepEqual(upstairs.writes, [{ method: "POST", path: check, body: valid, status: 200 }])
    const update = action(choices, "Update All")
    assert.equal(update.confirmed, true)
    const progress = await page(open, update)
    assert.equal(progress.watch_ms, 2000)
    assert.deepEqual(upstairs.writes.at(-1), {
      method: "POST",
      path: run,
      body: { ...valid, serverChannel: "stable" },
      status: 202
    })
    const stop = action(progress, "Stop Update")
    assert.equal(stop.confirmed, true)
    const stopped = await page(open, stop)
    assert.equal(stopped.watch_ms, 10000)
    assert.deepEqual(upstairs.writes.at(-1), {
      method: "DELETE",
      path: run,
      body: undefined,
      status: 200
    })
    assert.deepEqual(home.writes, [])
    assert.equal(upstairs.writes.length, 3)
  }
)

test("a remote check cannot run without explicit confirmation", mac, async (t) => {
  const { open, upstairs } = await office(t)
  const initial = await page(open, start("updates"))
  const input = action(initial, "Check for Updates")
  assert.equal(input.confirmed, true)
  const result = await open(line({ ...input, confirmed: false }))
  assert.equal(result.ok, false)
  assert.equal(upstairs.writes.length, 0)
  assert.equal(
    upstairs.reads.some((path) => path.startsWith("update?")),
    false
  )
})

test("read-only sessions never discover or manage remote updates", mac, async (t) => {
  const { open, upstairs } = await office(t, "read-only")
  const initial = await page(open, start("updates"))
  assert.equal(
    initial.actions.some((item) => item.title === "Check for Updates"),
    false
  )
  assert.deepEqual(upstairs.reads, [])
  assert.deepEqual(upstairs.writes, [])
})

test("remote updates reject changes to the connected account before posting", mac, async (t) => {
  const { open, upstairs, account } = await office(t)
  const initial = await page(open, start("updates"))
  const checked = await page(open, action(initial, "Check for Updates"))
  assert.equal(upstairs.writes.length, 1)
  account.userId = "another-account"
  const result = await finish(open, action(checked, "Update All"))
  assert.equal(result.ok, false)
  assert.equal(upstairs.writes.length, 1)
})

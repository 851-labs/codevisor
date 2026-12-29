import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import {
  route,
  rejected,
  busy,
  open,
  line,
  poll,
  click,
  start,
  finish,
  load,
  expectFailure
} from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

test("Skills pages preserve row actions, More, and Back across a 200-row boundary", async () => {
  function row(number) {
    const title = "Checklist " + number
    return {
      title,
      symbol: "book.closed",
      detail: "Review before release",
      directory: "internal-" + number,
      actions: [{ title: "View", run: () => ({ title, back: last }) }]
    }
  }
  function first() {
    return {
      title: "Skills",
      groups: [
        {
          title: "Installed Skills",
          note: "1–200 of 201",
          rows: Array.from({ length: 200 }, (_, i) => row(i + 1))
        }
      ],
      actions: [{ title: "More", run: last }]
    }
  }
  function last() {
    return {
      title: "Skills",
      back: first,
      groups: [{ title: "Installed Skills", note: "201–201 of 201", rows: [row(201)] }]
    }
  }
  const service = settingsService({ skills: first }, {})
  const page = await load(service)
  assert.equal(page.tab, "skills")
  assert.equal(page.back, false)
  assert.equal(page.groups[0].note, "1–200 of 201")
  assert.equal(page.groups[0].rows.length, 200)
  const more = page.actions[0]
  assert.equal(more.title, "More")
  const next = await load(service, click(page, more.id))
  assert.notEqual(next.token, page.token)
  assert.equal(next.back, true)
  assert.deepEqual(next.actions, [])
  const [row201] = next.groups[0].rows
  assert.deepEqual(row201, {
    title: "Checklist 201",
    value: "",
    detail: "Review before release",
    symbol: "book.closed",
    actions: [{ id: 1, title: "View", confirm: "", destructive: false, disabled: false }]
  })
  assert.deepEqual(service(line(click(page, page.groups[0].rows[0].actions[0].id))), rejected)
  const detail = await load(service, click(next, row201.actions[0].id))
  assert.equal(detail.title, "Checklist 201")
  const returned = await load(service, click(detail, 0))
  assert.equal(returned.groups[0].note, "201–201 of 201")
  const beginning = await load(service, click(returned, 0))
  assert.equal(beginning.groups[0].rows[199].title, "Checklist 200")
})

test("malformed requests and unknown, disabled or cross-tab actions leave the current token usable", async () => {
  const calls = []
  const skills = () => ({
    title: "Skills",
    actions: [
      { title: "Import", disabled: true, change: () => calls.push("import") },
      { title: "Add Manually", run: () => ({ title: "New Skill" }) }
    ]
  })
  const service = settingsService({ skills, plugins: () => ({ title: "Plugins" }) }, { write() {} })
  const page = await load(service)
  const [disabled, add] = page.actions
  assert.equal(disabled.disabled, true)
  for (const bad of [null, "{}", "@other:" + JSON.stringify(open), route + ":{", line(null)]) {
    assert.deepEqual(service(bad), rejected)
  }
  for (const input of [
    { ...open, tab: "toString" },
    { ...open, confirmed: true },
    { ...open, action: 1 },
    { ...open, fields: [{ key: "name", value: "Draft" }] },
    click(page, add.id, { tab: "plugins" }),
    click(page, add.id, { confirmed: true }),
    click(page, disabled.id),
    click(page, 0),
    click(page, 999),
    click(page, String(add.id)),
    click(page, 1.5),
    click(page, add.id, { fields: null })
  ])
    assert.deepEqual(service(line(input)), rejected)
  assert.equal((await load(service, click(page, add.id))).title, "New Skill")
  assert.deepEqual(calls, [])
})

function editor({ write }) {
  return {
    title: "New Skill",
    fields: [
      { key: "name", title: "Name", placeholder: "Deploy checklist", required: true },
      { key: "content", title: "Instructions", multiline: true, value: "Run tests\nReview changes" }
    ],
    actions: [{ title: "Create", change: write }],
    back: () => ({ title: "Skills" })
  }
}

function entries(name, content = "") {
  return [
    { key: "name", value: name },
    { key: "content", value: content }
  ]
}

test("a write requires the displayed fields in order and validates their values before dispatch", async () => {
  const writes = []
  const service = settingsService(
    { skills: editor },
    {
      write(values) {
        writes.push({ ...values })
        return { title: "Saved" }
      }
    }
  )
  const page = await load(service)
  assert.deepEqual(page.fields, [
    {
      key: "name",
      title: "Name",
      placeholder: "Deploy checklist",
      required: true,
      multiline: false,
      value: ""
    },
    {
      key: "content",
      title: "Instructions",
      placeholder: "",
      required: false,
      multiline: true,
      value: "Run tests\nReview changes"
    }
  ])
  const save = (fields) => click(page, page.actions[0].id, { fields })
  const [name, content] = entries("Review")
  for (const fields of [
    [name],
    [name, content, name],
    [content, name],
    [name, name],
    [name, { key: "other", value: "" }],
    [name, null],
    [name, { key: "content" }],
    entries(42),
    entries(""),
    entries(" \t "),
    entries("two\nlines"),
    entries("two\rlines"),
    entries("Review", "a\0b"),
    entries("\ud800"),
    entries("é".repeat(2048) + "x"),
    entries("Review", "🪴".repeat(32768) + "x")
  ])
    assert.deepEqual(service(line(save(fields))), rejected, JSON.stringify(fields).slice(0, 100))
  assert.equal((await load(service, save(entries("Review")))).title, "Saved")
  assert.deepEqual(writes, [{ name: "Review", content: "" }])
})

test("Back accepts an incomplete draft and saving preserves UTF-8 and line endings at both byte limits", async () => {
  const writes = []
  const service = settingsService(
    { skills: editor },
    {
      write(values) {
        writes.push({ ...values })
        return { title: "Skills" }
      }
    }
  )
  const blank = await load(service)
  assert.equal((await load(service, click(blank, 0))).title, "Skills")
  const page = await load(service)
  const name = "é".repeat(2048)
  const content = "🪴".repeat(32767) + " \r\n "
  await load(service, click(page, page.actions[0].id, { fields: entries(name, content) }))
  assert.deepEqual(writes, [{ name, content }])
})

function privacy({ write }) {
  return {
    title: "General",
    groups: [
      {
        title: "Privacy",
        rows: [
          {
            title: "Share usage analytics",
            checked: false,
            actions: [
              { title: "Turn On", confirm: "Enable on all devices?", change: () => write("enable") }
            ]
          }
        ]
      }
    ],
    actions: [
      {
        title: "Clear History",
        destructive: true,
        confirm: "Clear archived chats?",
        change: () => write("clear")
      }
    ]
  }
}

test("destructive and ordinary changes with prompts require explicit confirmation", async () => {
  const changes = []
  const service = settingsService(
    { general: privacy },
    {
      write(key) {
        changes.push(key)
        return { title: "General" }
      }
    }
  )
  for (const destructive of [false, true]) {
    const page = await load(service, { ...open, tab: "general" })
    const row = page.groups[0].rows[0]
    assert.equal(row.checked, false)
    const button = destructive ? page.actions[0] : row.actions[0]
    assert.equal(button.destructive, destructive)
    assert.equal(button.confirm, destructive ? "Clear archived chats?" : "Enable on all devices?")
    for (const confirmed of [false, "true", 1, undefined]) {
      assert.deepEqual(service(line(click(page, button.id, { confirmed }))), rejected)
    }
    await load(service, click(page, button.id, { confirmed: true }))
  }
  assert.deepEqual(changes, ["enable", "clear"])
})

test("read-only sessions disable row and page changes even when factories supply handlers", async () => {
  const changes = []
  const change = () => changes.push("changed")
  const service = settingsService(
    {
      skills: () => ({
        title: "Skills",
        groups: [
          {
            rows: [
              {
                title: "Review",
                actions: [
                  { title: "View", run: () => ({ title: "Review" }) },
                  { title: "Remove", confirm: "Remove Review?", destructive: true, change }
                ]
              }
            ]
          }
        ],
        actions: [{ title: "Install", change }]
      })
    },
    {}
  )
  const page = await load(service)
  const [view, remove] = page.groups[0].rows[0].actions
  const [install] = page.actions
  assert.equal(remove.disabled, true)
  assert.equal(install.disabled, true)
  assert.deepEqual(service(line(click(page, remove.id, { confirmed: true }))), rejected)
  assert.deepEqual(service(line(click(page, install.id))), rejected)
  assert.equal((await load(service, click(page, view.id))).title, "Review")
  assert.deepEqual(changes, [])
})

function hold() {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const calls = []
  return {
    calls,
    entered: entered.promise,
    resolve: release.resolve,
    reject: release.reject,
    run: (value) => {
      calls.push(value)
      entered.resolve()
      return release.promise
    }
  }
}

test("polls track one pending read, ignore unrelated keys and deliver its panel once", async () => {
  const read = hold()
  const service = settingsService({ skills: read.run }, {})
  assert.deepEqual(poll(service, "missing"), rejected)
  const key = start(service, open)
  await read.entered
  const waiting = { route, ok: true, waiting: true, key }
  assert.deepEqual(poll(service, key), waiting)
  assert.deepEqual(poll(service, [key]), rejected)
  assert.deepEqual(poll(service, "other"), rejected)
  assert.deepEqual(poll(service, key), waiting)
  read.resolve({ title: "Skills" })
  const page = await finish(service, key)
  assert.equal(page.title, "Skills")
  assert.deepEqual(poll(service, key), rejected)
  assert.equal(read.calls.length, 1)
})

test("a second click cannot restart a read or revive its consumed token", async () => {
  const read = hold()
  const skills = () => ({ title: "Skills", actions: [{ title: "More", run: read.run }] })
  const service = settingsService({ skills }, {})
  const page = await load(service)
  const more = click(page, page.actions[0].id)
  const key = start(service, more)
  assert.deepEqual(service(line(more)), rejected)
  await read.entered
  assert.deepEqual(service(line(more)), rejected)
  read.resolve(skills())
  const next = await finish(service, key)
  assert.notEqual(next.token, page.token)
  assert.deepEqual(service(line(more)), rejected)
  assert.equal(read.calls.length, 1)
})

test("previewing an unfinished form passes draft values and retires Save even if the read fails", async () => {
  const preview = hold()
  const writes = []
  function skills(context) {
    const page = editor(context)
    page.actions.push({ title: "Preview", run: preview.run })
    return page
  }
  const service = settingsService({ skills }, { write: (values) => writes.push(values) })
  const page = await load(service)
  const save = click(page, page.actions[0].id, { fields: entries("Review") })
  const draft = click(page, page.actions[1].id, { fields: entries("", "First step\nSecond step") })
  const key = start(service, draft)
  await preview.entered
  assert.deepEqual({ ...preview.calls[0] }, { name: "", content: "First step\nSecond step" })
  assert.deepEqual(service(line(save)), rejected)
  preview.reject(new Error("Disconnected while previewing"))
  await setImmediate()
  assert.deepEqual(poll(service, key), { ...rejected, key, reason: "unavailable" })
  assert.deepEqual(service(line(save)), rejected)
  await load(service)
  assert.deepEqual(writes, [])
})

test("only the latest tab read can publish a panel, in either completion order", async () => {
  for (const olderFirst of [true, false]) {
    const older = hold()
    const newer = hold()
    const service = settingsService({ skills: older.run, plugins: newer.run }, {})
    const oldKey = start(service, open)
    await older.entered
    const key = start(service, { ...open, tab: "plugins" })
    await newer.entered
    assert.notEqual(key, oldKey)
    assert.deepEqual(poll(service, oldKey), rejected)
    async function finishOldRead() {
      older.resolve({ title: "Skills" })
      await setImmediate()
      assert.deepEqual(poll(service, oldKey), rejected)
    }
    if (olderFirst) await finishOldRead()
    assert.deepEqual(poll(service, key), { route, ok: true, waiting: true, key })
    newer.resolve({
      title: "Plugins",
      actions: [{ title: "Browse", run: () => ({ title: "Marketplace" }) }]
    })
    const page = await finish(service, key)
    assert.equal(page.tab, "plugins")
    if (!olderFirst) await finishOldRead()
    assert.equal((await load(service, click(page, page.actions[0].id))).title, "Marketplace")
  }
})

test("an active write blocks double clicks and competing reads even when a superseded read finishes", async () => {
  const old = hold()
  const write = hold()
  const service = settingsService({ plugins: old.run, skills: editor }, { write: write.run })
  const plugins = { ...open, tab: "plugins" }
  const oldKey = start(service, plugins)
  await old.entered
  const page = await load(service)
  const create = click(page, page.actions[0].id, { fields: entries("Review") })
  const key = start(service, create)
  assert.deepEqual(service(line(create)), busy)
  await write.entered
  old.resolve({ title: "Plugins" })
  await setImmediate()
  assert.deepEqual(poll(service, oldKey), rejected)
  for (const input of [plugins, open, create, click(page, 0)]) {
    assert.deepEqual(service(line(input)), busy)
  }
  assert.deepEqual(poll(service, key), { route, ok: true, waiting: true, key })
  write.resolve({ title: "Skills", note: "Review created" })
  await setImmediate()
  assert.deepEqual(service(line(create)), rejected)
  assert.deepEqual(service(line(plugins)), busy)
  const saved = await finish(service, key)
  assert.equal(saved.note, "Review created")
  assert.deepEqual(service(line(create)), rejected)
  assert.equal(write.calls.length, 1)
  assert.equal(old.calls.length, 1)
  assert.equal((await load(service)).title, "New Skill")
})

test("disconnects distinguish unreadable pages from unconfirmed writes and allow a fresh read", async () => {
  const write = hold()
  const disconnected = new Error("Synthetic transport disconnected")
  const service = settingsService(
    {
      plugins() {
        throw disconnected
      },
      skills: editor
    },
    { write: write.run }
  )
  await expectFailure(service, { ...open, tab: "plugins" }, "unavailable")
  const page = await load(service)
  const create = click(page, page.actions[0].id, { fields: entries("Review") })
  const key = start(service, create)
  await write.entered
  write.reject(disconnected)
  await setImmediate()
  assert.deepEqual(service(line(open)), busy)
  assert.deepEqual(poll(service, key), { ...rejected, key, reason: "unconfirmed" })
  assert.deepEqual(poll(service, key), rejected)
  assert.deepEqual(service(line(create)), rejected)
  const reopened = await load(service)
  assert.notEqual(reopened.token, page.token)
  assert.equal(write.calls.length, 1)
})

test("the 900 KiB request limit counts the route and UTF-8 bytes before consuming a token", async () => {
  const write = hold()
  const service = settingsService({ skills: editor }, { write: write.run })
  const page = await load(service)
  const save = line(click(page, page.actions[0].id, { fields: entries("Checklist 🪴") }))
  const exact = save + " ".repeat(900 * 1024 - Buffer.byteLength(save))
  assert.deepEqual(service(exact + " "), rejected)
  const reply = service(exact)
  assert.equal(reply.waiting, true)
  await write.entered
  write.resolve({ title: "Saved" })
  assert.equal((await finish(service, reply.key)).title, "Saved")
  assert.equal(write.calls.length, 1)
})

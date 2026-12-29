import assert from "node:assert/strict"
import { test } from "node:test"

import { skillsPanel } from "./settings-skills.mjs"

const dir = "/data/skills"
const source = "https://github.com/example/skills/tree/main/tools"
const original = "---\nname: Deploy\ndescription: Deploy checklist\n---\nShip it.\n"
const deploy = installed("Deploy", "deploy", { description: "Deploy checklist" })
const remote = { name: "Release Plan", directoryName: "release-plan", alreadyExists: false }
const release = installed("Release Plan", "release-plan")
const byteLimit = 128 * 1024

function installed(name, directoryName, extra = {}) {
  return { name, directoryName, path: dir + "/" + directoryName, ...extra }
}

function list(...skills) {
  return { dir, skills }
}

function fixture(...skills) {
  const state = {
    info: { kind: "local", id: "server-one", machineId: "computer-one", version: "1" },
    listing: list(...skills),
    documents: new Map(),
    replies: [],
    reads: [],
    writes: [],
    refreshes: 0
  }
  const get = async (path) => {
    state.reads.push(path)
    if (path === "skills") return state.listing
    if (!state.documents.has(path)) throw new Error("Private read failure")
    return state.documents.get(path)
  }
  const write = async (method, path, body, status = 200) => {
    state.writes.push({ method, path, body, status })
    const reply = state.replies.shift()
    if (reply instanceof Error) throw reply
    if (typeof reply === "function") return reply()
    return reply
  }
  const refresh = () => {
    state.refreshes++
  }
  state.open = (interactive = true) =>
    skillsPanel({ get, write: interactive ? write : undefined, info: state.info, refresh })
  return state
}

function rows(page) {
  return page.groups.flatMap((group) => group.rows)
}

function action(owner, title) {
  const found = owner.actions.find((item) => item.title === title)
  assert.ok(found, title)
  assert.notEqual(typeof found.run === "function", typeof found.change === "function")
  if (found.change) assert.ok(found.confirm)
  return found
}

async function findAction(state) {
  const form = await action(await state.open(), "Add from URL").run()
  assert.equal(form.fields[0].required, true)
  return action(form, "Find Skills")
}

async function createAction(state) {
  const form = await action(await state.open(), "Add Manually").run()
  assert.equal(form.fields.find((field) => field.key === "name").required, true)
  assert.equal(form.fields.find((field) => field.key === "content").multiline, true)
  return action(form, "Create")
}

test("read-only browsing sorts names naturally, marks invalid skills and only loads requested content", async () => {
  const broken = installed("Tool 2", "private #2+?", { invalid: true })
  const state = fixture(installed("Tool 10", "tool-10"), broken)
  state.documents.set("skills/private%20%232%2B%3F", { content: "Incomplete\n" })

  const page = await state.open(false)
  assert.deepEqual(state.reads, ["skills"])
  assert.deepEqual(
    rows(page).map((row) => row.title),
    ["Tool 2", "Tool 10"]
  )
  assert.deepEqual(page.actions, [])
  assert.doesNotMatch(JSON.stringify(page), /private|\/data|Incomplete/)
  const first = rows(page)[0]
  assert.equal(first.detail, "Invalid SKILL.md")
  assert.equal(first.actions.length, 1)
  const detail = await action(first, "View").run()
  assert.equal(detail.fields[0].value, "Incomplete\n")
  assert.equal(detail.fields[0].multiline, true)
  assert.deepEqual(detail.actions, [])
  assert.equal(rows(await detail.back()).length, 2)
  assert.deepEqual(state.writes, [])
})

test("installed pages keep rows and literal labels bounded and return to the same page", async () => {
  const items = Array.from({ length: 200 }, (_, i) => installed(`Skill ${i}`, `item-${i}`))
  const last = installed("Z".repeat(200), "hidden-id", { description: "😀".repeat(400) })
  const state = fixture(...items, last)
  state.documents.set("skills/hidden-id", { content: original })
  const first = await state.open()
  assert.equal(rows(first).length, 200)
  const second = await action(first, "More").run()
  assert.equal(rows(second).length, 1)
  const [row] = rows(second)
  assert.ok(row.title.length <= 180 && row.detail.length <= 512 && row.detail.isWellFormed())
  const detail = await action(row, "Edit").run()
  assert.ok(detail.title.length <= 120)
  assert.equal(rows(await detail.back())[0].title, row.title)
  assert.equal(rows(await second.back())[0].title, "Skill 0")
  assert.deepEqual(state.writes, [])
})

test("saving preserves every byte including split Unicode and trailing whitespace under the original directory", async () => {
  const prior = original.padEnd(byteLimit - 1, "a") + "🌈\n"
  const state = fixture(installed("Deploy", "custom & old"))
  const path = "skills/custom%20%26%20old"
  state.documents.set(path, { content: prior })
  const page = await state.open()
  const detail = await action(rows(page)[0], "Edit").run()
  const values = Object.fromEntries(
    detail.fields.map(({ key, value, multiline }) => {
      assert.ok(multiline && Buffer.byteLength(value) <= byteLimit)
      return [key, value]
    })
  )
  assert.equal(values.content + values.content2, prior)
  const save = action(detail, "Save")
  await assert.rejects(save.change(values), /Make a change/)
  await assert.rejects(save.change({ ...values, content: "no header" }), /description/)
  await assert.rejects(
    save.change({ ...values, content: "---\nname:\ndescription: Example\n---\n" }),
    /name/
  )
  await assert.rejects(save.change({ content: original }), /field/)
  assert.deepEqual(state.writes, [])

  values.content = values.content.replace("Deploy", "Ship")
  values.content2 += "  Done.  \r\n"
  const content = prior.replace("Deploy", "Ship") + "  Done.  \r\n"
  state.replies.push(() => {
    state.documents.set(path, { content })
    return list(installed("Ship", "custom & old", { description: "Deploy checklist" }))
  })
  const result = await save.change({ ...values, directoryName: "elsewhere" })
  assert.equal(rows(result)[0].title, "Ship")
  assert.deepEqual(state.writes, [{ method: "PUT", path, body: { content }, status: 200 }])
  assert.equal(state.refreshes, 1)
})

test("save rejects a newer document and detects a server that returned the list without saving", async () => {
  const state = fixture(deploy)
  const path = "skills/deploy"
  state.documents.set(path, { content: original })
  const detail = await action(rows(await state.open())[0], "Edit").run()
  const save = action(detail, "Save")
  const values = { content: original + "More.\n" }
  state.documents.set(path, { content: original + "Other edit." })
  await assert.rejects(save.change(values), /changed/)
  assert.deepEqual(state.writes, [])
  state.documents.set(path, { content: original })
  state.replies.push(list(deploy))
  await assert.rejects(save.change(values), /verify/)
  assert.equal(state.writes.length, 1)
})

test("remove checks the snapshot and server, blocks double submission and verifies disappearance", async () => {
  const state = fixture(installed("Deploy", "custom #1"))
  const remove = action(rows(await state.open())[0], "Remove")
  assert.equal(remove.destructive, true)
  assert.match(remove.confirm, /every device/)
  assert.deepEqual(state.writes, [])

  state.listing.skills[0].name = "Replacement"
  await assert.rejects(remove.change(), /changed/)
  state.listing.skills[0].name = "Deploy"
  state.info.machineId = "computer-two"
  await assert.rejects(remove.change(), /changed/)
  state.info.machineId = "computer-one"
  assert.deepEqual(state.writes, [])

  state.replies.push(state.listing, list())
  await assert.rejects(remove.change(), /verify/)
  const pending = remove.change({ directoryName: "other" })
  await assert.rejects(remove.change(), /progress/)
  const result = await pending
  assert.match(result.groups[0].note, /No skills/)
  assert.equal(state.writes.length, 2)
  assert.deepEqual(state.writes[1], {
    method: "DELETE",
    path: "skills/custom%20%231",
    body: undefined,
    status: 200
  })
})

test("manual creation omits blank content, accepts a body and honors the name in pasted frontmatter", async () => {
  const cases = [
    [
      { name: " Deploy ", content: "  " },
      { name: "Deploy", description: "" }
    ],
    [
      { name: "Deploy", description: "Deploy checklist", content: "\nShip it.\n" },
      { name: "Deploy", description: "Deploy checklist", content: "Ship it." }
    ],
    [
      { name: "Fallback", content: original },
      { name: "Fallback", description: "", content: original.trim() }
    ]
  ]
  for (const [values, body] of cases) {
    const state = fixture()
    state.documents.set("skills/deploy", { content: original })
    state.replies.push(list(deploy))
    const create = await createAction(state)
    assert.deepEqual(state.writes, [])
    const result = await create.change(values)
    assert.deepEqual(state.writes, [{ method: "POST", path: "skills", body, status: 201 }])
    assert.equal(state.refreshes, 1)
    assert.equal(rows(result)[0].title, "Deploy")
  }
})

test("invalid fields fail before creation and bad receipts cannot present success", async () => {
  const state = fixture()
  const create = await createAction(state)
  for (const values of [
    {},
    { name: "  " },
    { name: "a\nb" },
    { name: "é".repeat(2049) },
    { name: "Deploy", description: 1 },
    { name: "Deploy", content: "\0" },
    { name: "Deploy", content: "é".repeat(byteLimit / 2 + 1) },
    { name: "Deploy", content: "---\nname: Broken" }
  ])
    await assert.rejects(create.change(values))
  assert.deepEqual(state.writes, [])
  for (const reply of [list(), list(release), { skills: [deploy] }]) {
    state.replies.push(reply)
    await assert.rejects(create.change({ name: "Deploy" }), /verify/)
  }
})

test("discovery keeps the source private, excludes installed skills and imports only selected directories across pages", async () => {
  const state = fixture(deploy)
  const find = await findAction(state)
  const items = Array.from({ length: 199 }, (_, i) => ({
    name: `Check ${i}`,
    directoryName: `check-${i}`,
    alreadyExists: false
  }))
  const existing = { name: "Deploy", directoryName: "deploy", alreadyExists: true }
  state.replies.push({ skills: [existing, ...items, remote] })
  assert.deepEqual(state.writes, [])
  const results = await find.change({ source: " " + source + " " })
  assert.deepEqual(state.writes, [
    {
      method: "POST",
      path: "skills/discover-remote",
      body: { source },
      status: 200
    }
  ])
  assert.equal(state.refreshes, 0)
  assert.equal(rows(results).length, 200)
  assert.equal(rows(results)[0].value, "Already added")
  assert.equal(rows(results)[0].actions, undefined)
  assert.equal(rows(results)[1].checked, true)
  const cleared = await action(results, "Deselect All").run()
  const empty = action(cleared, "Import 0 Skills")
  assert.equal(empty.disabled, true)
  await assert.rejects(empty.change(), /Choose/)
  const all = await action(cleared, "Select All").run()
  assert.equal(action(all, "Import 200 Skills").disabled, false)
  const next = await action(cleared, "More").run()
  assert.doesNotMatch(JSON.stringify(next), /github|release-plan/)
  const selected = await action(rows(next)[0], "Select").run()
  const first = await selected.back()
  assert.equal(rows(first)[1].checked, false)
  assert.equal(rows(await action(first, "More").run())[0].checked, true)
  assert.equal(state.writes.length, 1)

  state.replies.push(list(deploy, release))
  const result = await action(first, "Import 1 Skill").change({ source: "other", skillNames: [] })
  assert.deepEqual(state.writes[1], {
    method: "POST",
    path: "skills/import-remote",
    body: { source, skillNames: ["release-plan"] },
    status: 201
  })
  assert.equal(state.refreshes, 1)
  assert.deepEqual(
    rows(result).map((row) => row.title),
    ["Deploy", "Release Plan"]
  )
})

test("discovery rejects unsafe or ambiguous sources before transport and offers a way back from no results", async () => {
  const state = fixture()
  const find = await findAction(state)
  for (const url of [
    "git@example.org:project",
    "file:///repo",
    "https://localhost/a/b",
    "http://github.com/a/b",
    "https://github.com.example/a/b",
    "https://user@github.com/a/b",
    "https://github.com/a",
    source + "/..",
    source + "?x=y",
    source + "#ref",
    source + "/%2e%2e",
    source + "\n",
    "https://github.com/a/b/tree/--option",
    "https://gitlab.com/a/b/-/blob/main/x"
  ])
    await assert.rejects(find.change({ source: url }))
  assert.deepEqual(state.writes, [])
  state.replies.push({ skills: [] })
  const page = await find.change({ source: "https://gitlab.com/team/project/-/tree/main/skills" })
  assert.match(page.groups[0].note, /No skills found/)
  assert.deepEqual(page.actions, [])
  const sourcePage = await page.back()
  assert.equal(sourcePage.fields[0].key, "source")
  assert.equal((await sourcePage.back()).title, "Skills")
  assert.equal(state.writes.length, 1)
})

test("ambiguous candidates, stale installations and partial receipts never count as a selected import", async () => {
  const state = fixture()
  const find = await findAction(state)
  for (const skills of [
    [remote, remote],
    [{ ...remote, alreadyExists: "false" }],
    [{ ...remote, directoryName: "../x" }]
  ]) {
    state.replies.push({ skills })
    await assert.rejects(find.change({ source }), /read/)
  }
  const another = {
    name: "Deploy",
    directoryName: "deploy",
    description: "Deploy checklist",
    alreadyExists: false
  }
  state.replies.push({ skills: [remote, another] })
  const choices = await find.change({ source })
  const submit = action(choices, "Import 2 Skills")
  state.listing = list(release)
  await assert.rejects(submit.change(), /changed/)
  assert.ok(state.writes.every((call) => call.path === "skills/discover-remote"))
  state.listing = list()
  for (const receipt of [
    list(release),
    list(release, deploy, installed("Extra", "extra")),
    list(release, { ...deploy, name: "Changed" })
  ]) {
    state.replies.push(receipt)
    await assert.rejects(submit.change(), /differ/)
  }
  assert.deepEqual(state.writes.at(-1).body.skillNames, ["release-plan", "deploy"])
})

test("invalid lists can be retried and transport errors never echo private details", async () => {
  const state = fixture()
  for (const invalid of [
    list(deploy, deploy),
    list({ ...deploy, path: "/different" }),
    list(installed("Bad", "..")),
    list({ ...deploy, invalid: 1 }),
    { dir, skills: null }
  ]) {
    state.listing = invalid
    const failed = await state.open()
    assert.match(failed.groups[0].note, /load/)
    assert.deepEqual(rows(failed), [])
    state.listing = list({ ...deploy, description: "/private/location" })
    const recovered = await action(failed, "Retry").run()
    assert.doesNotMatch(JSON.stringify(recovered), /private|\/data/)
    assert.equal(rows(recovered)[0].title, "Deploy")
  }
  const edit = action(rows(await state.open())[0], "Edit")
  await assert.rejects(edit.run(), /Couldn’t read this skill/)
  state.documents.set("skills/deploy", { content: ["Private"] })
  await assert.rejects(edit.run(), /Couldn’t read this skill/)
  state.replies.push(new Error("Private write failure"))
  const create = await createAction(state)
  await assert.rejects(create.change({ name: "Ship" }), /Couldn’t create the skill/)
})

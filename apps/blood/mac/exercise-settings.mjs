import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"

const route = "@settings-panel"
const instructions = "---\nname: review\ndescription: Review a change\n---\n\nReview the changes.\n"
const path = "/v1/skills/review"

async function page(request, input) {
  let reply = await request(route, input)
  assert.equal(reply.route, route)
  assert.equal(reply.waiting, true)
  const task = reply.key
  assert.ok(task)
  while (reply.waiting) {
    await setImmediate()
    reply = await request(route, { task })
    assert.equal(reply.key, task)
  }
  assert.equal(reply.ok, true)
  assert.equal(reply.panel.tab, "skills")
  return reply.panel
}

export async function exerciseSettings(request, mode, { pages, routes }) {
  const dir = "/skills"
  const skill = {
    name: "review",
    directoryName: "review",
    description: "Review a change",
    path: dir + "/review"
  }
  const library = { dir, skills: [skill] }
  pages.set("/v1/skills", library)
  pages.set(path, { content: instructions })
  const input = { tab: "skills", token: "", action: 0, fields: [], confirmed: false }
  const list = await page(request, input)
  const row = list.groups[0].rows[0]
  assert.equal(row.title, skill.name)
  const editable = mode === "interactive"
  assert.equal(row.actions[0].title, editable ? "Edit" : "View")
  const editor = await page(request, { ...input, token: list.token, action: row.actions[0].id })
  const [field] = editor.fields
  assert.equal(field.value, instructions)
  const content = instructions + "Check the Mac build.\n"
  const form = {
    ...input,
    token: editor.token,
    action: editor.actions[0]?.id ?? 1,
    fields: [{ key: field.key, value: content }]
  }
  if (!editable) {
    assert.equal(editor.actions.length, 0)
    assert.equal((await request(route, { ...form, confirmed: true })).ok, false)
    return
  }
  const save = editor.actions[0]
  assert.equal(save.title, "Save")
  assert.ok(save.confirm && save.writing)
  assert.equal((await request(route, form)).ok, false)
  routes["PUT " + path] = (body) => {
    assert.equal(body.content, content)
    pages.set(path, { content })
    return { status: 200, body: library }
  }
  const result = await page(request, { ...form, confirmed: true })
  assert.equal(result.title, "Skills")
  assert.equal(pages.get(path).content, content)
  assert.equal((await request(route, { ...form, confirmed: true })).ok, false)
}

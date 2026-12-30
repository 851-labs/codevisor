import assert from "node:assert/strict"
import { test } from "node:test"

import { messageId } from "./delivery-fixture.mjs"
import { choice, skillFixture, uuid } from "./launch-skills-fixture.mjs"
import { worktreeModels } from "./worktree-models.mjs"

const review = { name: "Changes", invocation: "/review", source: "Plugin", hint: "Review changes." }
const style = {
  name: "style",
  invocation: "/style",
  source: "Codevisor",
  hint: "Check formatting."
}
const projectLookup = "GET /v1/composer-skills?projectId=project"
const scratchLookup = "GET /v1/composer-skills"
const text = '/review "two words"'
const side = { ...choice, workspace: "workspace" }
const scratch = { ...choice, project: "" }
const other = { ...choice, project: "other" }
const original = { ...choice, model: "large" }

test("New Chat offers the confirmed model alias without commands or another inspection", async (t) => {
  const f = await skillFixture(t)
  const skill_ticket = await offer(f)
  const discovery = "GET /v1/capabilities"
  const base = discovery + "?" + new URLSearchParams({ cwd: f.root, harnessId: choice.harness })
  const confirmed = base + "&config.model=lite"
  assert.deepEqual(f.inspections(), [discovery, base, confirmed])
  assert.deepEqual(f.writes(), [])

  const request = { text, skill_ticket }
  const reply = await f.launch(request)
  assert.equal(reply.delivery, "accepted")
  assert.deepEqual(await f.launch({ ...request, retry: true }), reply)
  assert.deepEqual(f.writes(), ["POST /v1/workspaces", promptPath(reply.workspace.home.id)])
  assert.deepEqual(f.inspections(), [discovery, base, confirmed, base, confirmed])
  exactPrompt(f, text)
})

test("a project skill reaches the new Side Chat in the selected workspace", async (t) => {
  const f = await skillFixture(t, { installed: false })
  const skill_ticket = await offer(f, side)
  const draft = '  /style "two words"\nKeep  spacing. 🌱'
  const reply = await f.launch({ ...side, run_location: "sideChat", text: draft, skill_ticket })
  assert.equal(reply.delivery, "accepted")
  assert.equal(reply.key, side.workspace)
  assert.deepEqual(f.writes(), ["POST /v1/sessions", promptPath(reply.side.id)])
  exactPrompt(f, draft)
})

test("scratch discovery has no project or session and its skill opens a fresh chat", async (t) => {
  const f = await skillFixture(t)
  const skill_ticket = await offer(f, scratch)
  const draft = "/style notes"
  const reply = await f.launch({ ...scratch, text: draft, skill_ticket })
  assert.equal(reply.delivery, "accepted")
  assert.deepEqual(f.writes(), [
    "POST /v1/projects/scratch",
    "POST /v1/workspaces",
    promptPath(reply.workspace.home.id)
  ])
  assert.ok(f.lookups().every((lookup) => lookup === scratchLookup))
  exactPrompt(f, draft)
})

test("ordinary text mentioning a skill still launches without a skill ticket or lookup", async (t) => {
  const f = await skillFixture(t)
  await f.select()
  const draft = "Explain /review and /style"
  const reply = await f.launch({ text: draft })
  assert.equal(reply.delivery, "accepted")
  assert.deepEqual(f.lookups(), [])
  exactPrompt(f, draft)
})

test("a superseded selection cannot fetch skills or launch after returning to the same model", async (t) => {
  const f = await skillFixture(t)
  const stale = await offer(f)
  await f.select(original)
  const fresh = await f.select()
  assert.notEqual(fresh, stale)

  const route = "@opening-skills:" + stale
  assert.equal((await f.open(route)).ok, false)
  assert.deepEqual(f.lookups(), [projectLookup])
  const current = await f.open("@opening-skills:" + fresh)
  assert.deepEqual(current.skills, [review, style])
  await blocked(f, { skill_ticket: stale })
})

test("declined skill routes cannot query a project or authorize a launch", async (t) => {
  const f = await skillFixture(t)
  const ticket = await f.select()
  for (const suffix of [messageId, f.ticket, ticket + ":other", ticket + "?projectId=other"]) {
    const route = "@opening-skills:" + suffix
    assert.equal((await f.open(route)).ok, false)
  }
  assert.deepEqual(f.lookups(), [])
  await blocked(f, { skill_ticket: messageId })
})

test("a parameter ticket alone is not a displayed skill offer", async (t) => {
  const f = await skillFixture(t)
  const skill_ticket = await f.select()
  await blocked(f, { skill_ticket })
  assert.deepEqual(f.lookups(), [])
})

for (const { name, ...fields } of [
  { name: "missing skill ticket", skill_ticket: undefined },
  { name: "malformed skill ticket", skill_ticket: "invalid" },
  { name: "unrelated skill ticket", skill_ticket: messageId },
  { name: "original model alias", text: "/outline changes" },
  { name: "display name in place of the alias", text: "/Changes" },
  { name: "partial invocation", text: "/review-more" },
  { name: "unoffered qualified alias", text: "/review:other check" },
  { name: "session command", text: "/compact" },
  { name: "unclosed quote tag", text: "/review <codevisor-quote" },
  { name: "malformed event tag", text: "/review\n</CODEVISOR-event" }
]) {
  test("New Chat blocks drafts with " + name + " before creation", async (t) => {
    const f = await skillFixture(t)
    const skill_ticket = await offer(f)
    await blocked(f, { skill_ticket, ...fields })
    assert.deepEqual(f.writes(), [])
  })
}

for (const { name, query, fields } of [
  { name: "model", query: choice, fields: { model: "large" } },
  { name: "project", query: other, fields: { project: "project" } },
  { name: "workspace", query: side, fields: { workspace: "", run_location: "projectDirectory" } }
]) {
  test("an offered project skill cannot cross " + name + " boundaries", async (t) => {
    const f = await skillFixture(t)
    const skill_ticket = await offer(f, query)
    await blocked(f, { ...query, ...fields, text: "/style check", skill_ticket })
  })
}

test("a worktree skill offer cannot follow a replacement harness account", async (t) => {
  const f = await skillFixture(t, { installed: false })
  const skill_ticket = await offer(f)
  f.provider.harness.auth.activeAccountId = "other-team"
  await blocked(f, { skill_ticket })
})

test("a confirmed model without native skills cannot inherit the original model alias", async (t) => {
  const f = await skillFixture(t)
  delete f.provider.skills
  const skill_ticket = await f.select()
  const route = "@opening-skills:" + skill_ticket
  assert.deepEqual(await f.open(route), { route, ok: true, skills: [style] })
  await blocked(f, { text: "/outline notes", skill_ticket })
})

test("a native alias withdrawn by the confirmed model cannot reach the first prompt", async (t) => {
  const f = await skillFixture(t)
  const skill_ticket = await offer(f)
  f.provider.skills.skills[0].invocation = "/renamed"
  await blocked(f, { skill_ticket })
})

test("an identically named native skill cannot replace an offered project skill", async (t) => {
  const f = await skillFixture(t)
  const skill_ticket = await offer(f)
  f.provider.skills.skills.push({ name: "style", invocation: "/style", source: "plugin" })
  await blocked(f, { text: "/style check", skill_ticket })
})

test("a withdrawn project skill is rechecked before the first prompt", async (t) => {
  const f = await skillFixture(t)
  const skill_ticket = await offer(f)
  f.extra.skills = []
  await blocked(f, { text: "/style check", skill_ticket })
  assert.deepEqual(f.lookups(), [projectLookup, projectLookup])
})

test("a withdrawn global skill cannot create a scratch project", async (t) => {
  const f = await skillFixture(t)
  const skill_ticket = await offer(f, scratch)
  f.extra.skills = []
  await blocked(f, { ...scratch, text: "/style notes", skill_ticket })
  assert.deepEqual(f.lookups(), [scratchLookup, scratchLookup])
  assert.deepEqual(f.writes(), [])
})

test("a skill removed during workspace creation cannot reach the new session", async (t) => {
  const f = await skillFixture(t, {
    onCreate() {
      f.extra.skills = []
    }
  })
  const skill_ticket = await offer(f)
  await blocked(f, { text: "/style check", skill_ticket })
  assert.deepEqual(f.writes(), ["POST /v1/workspaces"])
})

async function offer(f, query = choice) {
  const ticket = await f.select(query)
  assert.deepEqual(f.lookups(), [])
  const before = f.inspections()
  const route = "@opening-skills:" + ticket
  const reply = await f.open(route)
  assert.deepEqual(reply, { route, ok: true, skills: [review, style] })
  assert.deepEqual(f.inspections(), before)
  const lookup = query.project ? scratchLookup + "?projectId=" + query.project : scratchLookup
  assert.deepEqual(f.lookups(), [lookup])
  return ticket
}

async function blocked(f, fields) {
  const reply = await f.launch({ text, ...fields })
  assert.equal(reply.delivery, "blocked")
  assert.deepEqual(f.prompts, [])
  assert.ok(!f.writes().some((path) => path.endsWith("/prompt")))
}

function promptPath(id) {
  return "POST /v1/sessions/" + id + "/prompt"
}

function exactPrompt(f, expected) {
  assert.equal(f.prompts.length, 1)
  const [{ clientActionId, ...prompt }] = f.prompts
  assert.match(clientActionId, uuid)
  assert.deepEqual(prompt, { text: expected, messageId: f.ticket, delivery: "queue" })
}

test("the confirmed native skill still works if the optional project list is unavailable", async (t) => {
  const f = await skillFixture(t)
  const skill_ticket = await f.select()
  f.extra.skills = null
  const route = "@opening-skills:" + skill_ticket
  assert.deepEqual(await f.open(route), { route, ok: true, skills: [review] })
  const reply = await f.launch({ text, skill_ticket })
  assert.equal(reply.delivery, "accepted")
  exactPrompt(f, text)
})

for (const route of ["@parameters:selected", "@opening-skills:first"]) {
  for (const change of ["catalog", "model"]) {
    test(
      route + " discards results when the " + change + " changes during verification",
      async () => {
        const settings = {
          skillTicket: "first",
          open: () => ({ route, ok: true, catalog: [review] }),
          loadSkills: async () => ({ route, ok: true, skills: [style] })
        }
        const projects = { settings }
        const { open } = worktreeModels({
          live: true,
          projects,
          async checkMachine() {
            if (change === "catalog") projects.settings = { ...settings }
            else settings.skillTicket = "second"
          }
        })
        assert.deepEqual(await open(route), { route, ok: false })
      }
    )
  }
}

test("a first prompt starting with a pasted file path needs no skill offer", async (t) => {
  const f = await skillFixture(t)
  await f.select()
  const path = "  /tmp/Ångström/notes.md compare it with /tmp/notes.md"
  const reply = await f.launch({ text: path })
  assert.equal(reply.delivery, "accepted")
  assert.deepEqual(f.lookups(), [])
  exactPrompt(f, path)
})

function dollarSkills(f) {
  f.provider.skills = { invocationPrefix: "$", skills: [{ name: "review", invocation: "$review" }] }
}

for (const testCase of [
  { text: "$review changes", location: choice, load: false },
  { text: "$review changes", location: scratch, load: false },
  { text: "$style please", location: choice, load: true }
]) {
  test(
    "a leading dollar skill needs its displayed ticket before creation in " +
      (testCase.location.project || "Scratch") +
      ": " +
      testCase.text,
    async (t) => {
      const f = await skillFixture(t)
      dollarSkills(f)
      const ticket = await f.select(testCase.location)
      if (testCase.load) assert.equal((await f.open("@opening-skills:" + ticket)).ok, true)
      await blocked(f, { ...testCase.location, text: testCase.text })
      assert.deepEqual(f.writes(), [])
    }
  )
}

for (const draft of ["$review changes", "$style please", "$PATH is blank", "$10 for two"]) {
  test(
    "dollar skills and ordinary dollar signs keep their exact spelling in " + draft,
    async (t) => {
      const f = await skillFixture(t)
      dollarSkills(f)
      const ticket = await f.select()
      const { skills } = await f.open("@opening-skills:" + ticket)
      assert.deepEqual(
        skills.map((x) => x.invocation),
        ["$review", "$style"]
      )
      const fields =
        draft.startsWith("$review") || draft.startsWith("$style") ? { skill_ticket: ticket } : {}
      const result = await f.launch({ text: draft, ...fields })
      assert.equal(result.delivery, "accepted")
      exactPrompt(f, draft)
    }
  )
}

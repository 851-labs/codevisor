import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionSkills } from "./composer-skills.mjs"
import { chat, sessionId } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { submission } from "./reader.mjs"
import { managedClient } from "./worktree.mjs"

function catalog(prefix = "/") {
  return {
    invocationPrefix: prefix,
    skills: [
      {
        name: "release-notes",
        invocation: prefix + "release-notes",
        description: "Summarize recent changes.",
        source: "project"
      }
    ]
  }
}

async function clientWithSkills(t, mode = "interactive", prefix = "/") {
  const server = await managedServer(t)
  server.detail.skills = catalog(prefix)
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const page = await client.open(sessionId)
  const send = (text) =>
    submission(
      "@send:" +
        JSON.stringify({ session: sessionId, ticket: page.ticket, text, files: [], retry: false }),
      client.submit
    )
  return { ...server, client, send, page }
}

for (const prefix of ["$", "/"])
  test("selecting a session skill sends the original " + prefix + " invocation once", async (t) => {
    const { page, prompts, send } = await clientWithSkills(t, "interactive", prefix)
    assert.deepEqual(page.skills, [
      {
        name: "release-notes",
        invocation: prefix + "release-notes",
        source: "Project",
        hint: "Summarize recent changes."
      }
    ])
    const text = "  " + prefix + "release-notes Explain the changes."
    assert.equal((await send(text)).delivery, "accepted")
    await send(text)
    assert.deepEqual(
      prompts.map((p) => p.text),
      [text]
    )
  })

test("only the exact slash invocation is eligible and the rest of the prompt stays validated", async (t) => {
  const { send, prompts } = await clientWithSkills(t)
  for (const text of [
    "/plan",
    "/release",
    "/release-notes-extra",
    "/release-notes <codevisor-quote>",
    "/release-notes ".padEnd(24_001, "a"),
    "/release-notes \0"
  ])
    assert.equal((await send(text)).delivery, "blocked")
  assert.deepEqual(prompts, [])
})

test("missing or changed session skills are rechecked before posting", async (t) => {
  const { send, prompts, detail } = await clientWithSkills(t)
  for (const next of [
    undefined,
    catalog("$"),
    { ...catalog(), commands: ["release-notes"] },
    { ...catalog(), private: true }
  ]) {
    detail.skills = next
    assert.equal((await send("/release-notes Explain")).delivery, "blocked")
  }
  assert.deepEqual(prompts, [])
})

test("read-only clients do not receive the active skill catalog", async (t) => {
  const { page, requests } = await clientWithSkills(t, "read-only")
  assert.equal(page.skills, undefined)
  assert.ok(requests.every((path) => path.startsWith("GET ")))
})

test("hidden and ambiguous entries never become selectable skills", () => {
  const { detail } = chat()
  detail.skills = catalog()
  const [base] = detail.skills.skills
  for (const entry of [
    { private: true },
    { invocation: "/help" },
    { invocation: "/release-notes extra" },
    { metadata: { hidden: true } },
    { source: "other" }
  ]) {
    detail.skills.skills = [{ ...base, ...entry }]
    assert.deepEqual(sessionSkills(detail), [])
  }
  for (const name of [
    "help",
    "plan",
    "../secret",
    "two words",
    "bad\nname",
    "bearer-token",
    "z".repeat(97)
  ]) {
    detail.skills.skills = [{ name, invocation: "/" + name }]
    assert.deepEqual(sessionSkills(detail), [])
  }
  detail.skills.skills = [base, { ...base, name: "Release-Notes", invocation: "/Release-Notes" }]
  assert.deepEqual(sessionSkills(detail), [])
})

test("only portable public fields are exposed and descriptions are bounded", () => {
  const { detail } = chat()
  detail.skills = catalog("$")
  const [skill] = detail.skills.skills
  skill.path = "/tmp/private"
  skill.description = "a".repeat(1024)
  assert.deepEqual(sessionSkills(detail), [
    { name: "release-notes", invocation: "$release-notes", source: "Project", hint: "" }
  ])
  detail.skills.skills = Array.from({ length: 140 }, (_, i) => ({
    name: "tool-" + i,
    invocation: "$tool-" + i
  }))
  assert.equal(sessionSkills(detail).length, 140)
  assert.ok(sessionSkills(detail).some((entry) => entry.name === "tool-139"))
  detail.session.metadata = { private: true }
  assert.deepEqual(sessionSkills(detail), [])
})

const lookup = "/v1/composer-skills?projectId=project&sessionId=" + sessionId
const extra = { name: "check-style", description: "Check project style.", builtin: false }

async function loadProject(t, prefix = "/") {
  const server = await clientWithSkills(t, "interactive", prefix)
  const { requests, pages, client, page } = server
  assert.ok(!requests.some((r) => r.includes("composer-skills")))
  pages.set("/v1/composer-skills", {
    skills: [
      extra,
      { name: "Release-Notes", builtin: false },
      { name: "hidden-skill", private: true, builtin: true }
    ]
  })
  const key = "@skills:" + sessionId + ":" + page.ticket
  const result = await client.open(key)
  assert.equal(result.route, key)
  assert.equal(result.ok, true)
  assert.deepEqual(
    requests.filter((r) => r.includes("composer-skills")),
    ["GET " + lookup]
  )
  return { ...server, result }
}

test("project skills use the current session prefix and native entries win case-insensitively", async (t) => {
  const { result } = await loadProject(t, "$")
  assert.deepEqual(
    result.skills.map((skill) => [skill.invocation, skill.source]),
    [
      ["$check-style", "Codevisor"],
      ["$release-notes", "Project"]
    ]
  )
})

test("a verified project slash skill is checked at send and reaches the same session", async (t) => {
  const { send, requests, prompts } = await loadProject(t)
  assert.equal((await send("/check-style Check README")).delivery, "accepted")
  assert.deepEqual(
    prompts.map((p) => p.text),
    ["/check-style Check README"]
  )
  assert.deepEqual(
    requests.filter((r) => r.includes("composer-skills")),
    ["GET " + lookup, "GET " + lookup]
  )
})

test("project skills that were removed, renamed or shadowed cannot start a send", async (t) => {
  const { send, pages, prompts, detail } = await loadProject(t)
  for (const skills of [
    [],
    [{ ...extra, name: "other" }],
    [{ ...extra, description: "Something else." }]
  ]) {
    pages.set("/v1/composer-skills", { skills })
    assert.equal((await send("/check-style Check README")).delivery, "blocked")
  }
  pages.set("/v1/composer-skills", { skills: [extra] })
  detail.skills.skills.push({ name: extra.name, invocation: "/check-style", source: "project" })
  assert.equal((await send("/check-style Check README")).delivery, "blocked")
  assert.deepEqual(prompts, [])
})

test("a project catalog works for an agent without a native skill list", async (t) => {
  const server = await managedServer(t)
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  server.pages.set("/v1/composer-skills", { skills: [extra] })
  const page = await client.open(sessionId)
  const result = await client.open("@skills:" + sessionId + ":" + page.ticket)
  assert.equal(result.skills[0].invocation, "/check-style")
})

test("a superseded ticket cannot look up refreshed project skills", async (t) => {
  const { client, page, requests } = await clientWithSkills(t)
  const next = await client.open(sessionId)
  assert.notEqual(page.ticket, next.ticket)
  const result = await client.open("@skills:" + sessionId + ":" + page.ticket)
  assert.equal(result.ok, false)
  assert.ok(!requests.some((r) => r.includes("composer-skills")))
})

test("a missing project catalog leaves the native skill usable", async (t) => {
  const { client, page, pages, send } = await clientWithSkills(t)
  pages.set("/v1/composer-skills", { private: true, skills: [extra] })
  await assert.rejects(() => client.open("@skills:" + sessionId + ":" + page.ticket))
  assert.equal((await send("/release-notes Check README")).delivery, "accepted")
})

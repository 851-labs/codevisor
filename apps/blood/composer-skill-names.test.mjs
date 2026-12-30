import assert from "node:assert/strict"
import { test } from "node:test"

import { catalogSkills, leadingSkill, projectSkills, sessionSkills } from "./composer-skills.mjs"

const session = { origin: "codevisor" }
const review = { name: "Review", invocation: "/review", source: "project" }

function catalog(skills, invocationPrefix = "/", commands = []) {
  return { skills, invocationPrefix, commands }
}

test("Muse display names survive and only the exact selector starts a prompt", () => {
  const skills = catalog([
    review,
    { name: "Changes", invocation: "/repo:diff.v2", source: "plugin" }
  ])
  const choices = catalogSkills(skills)
  assert.deepEqual(choices, [
    { name: "Changes", invocation: "/repo:diff.v2", source: "Plugin", hint: "" },
    { name: "Review", invocation: "/review", source: "Project", hint: "" }
  ])
  assert.deepEqual(sessionSkills({ session, skills }), choices)
  assert.equal(leadingSkill("   /review\nthis", choices), choices[1])
  assert.equal(leadingSkill("/repo:diff.v2 details", choices), choices[0])
  for (const text of ["/Review", "/Changes", "/review-more", "$review", "try /review"])
    assert.equal(leadingSkill(text, choices), undefined)
})

test("native names and selectors both take priority over Codevisor entries", () => {
  const skills = catalog(
    [
      { name: "Lint", invocation: "$check", source: "builtin" },
      { name: "format", invocation: "$format", source: "user" }
    ],
    "$"
  )
  const extra = [
    { name: "CHECK", source: "codevisor" },
    { name: "lint", source: "codevisor" },
    { name: "Deploy", description: "Ship changes.", source: "codevisor" }
  ]
  assert.deepEqual(catalogSkills(skills, extra), [
    { name: "Deploy", invocation: "$Deploy", source: "Codevisor", hint: "Ship changes." },
    { name: "format", invocation: "$format", source: "Personal", hint: "" },
    { name: "Lint", invocation: "$check", source: "Built-in", hint: "" }
  ])
})

test("ambiguous names or selectors cannot be recovered by reordering or fallback", () => {
  const native = [
    { name: "Check", invocation: "/first" },
    { name: "check", invocation: "/second" },
    { name: "Other", invocation: "/SECOND" },
    { name: "Third", invocation: "/second" },
    review
  ]
  const extra = ["first", "Check", "other", "Second", "style", "Style"].map((name) => ({ name }))
  for (const rows of [native, native.toReversed()]) {
    assert.deepEqual(catalogSkills(catalog(rows), extra), catalogSkills(catalog([review])))
  }
})

test("commands reserve slash names and aliases but only a session can offer compact", () => {
  const commands = ["compact", "/Custom", "build"]
  const names = [
    "plan",
    "FORK",
    "Goal",
    "persistent",
    "compact",
    "clear",
    "help",
    "exit",
    "custom",
    "Build"
  ]
  const native = names.flatMap((name, index) => [
    { name, invocation: "/alias-" + index },
    { name: "item-" + index, invocation: "/" + name }
  ])
  const skills = catalog([...native, review], "/", commands)
  const extra = names.map((name) => ({ name }))
  const expected = catalogSkills(catalog([review]))
  assert.deepEqual(catalogSkills(skills), expected)
  assert.deepEqual(catalogSkills(catalog([review], "/", commands), extra), expected)
  assert.deepEqual(sessionSkills({ session, skills }), [
    {
      name: "compact",
      invocation: "/compact",
      source: "Command",
      command: true,
      hint: "Summarize this chat to free up context."
    },
    ...expected
  ])
  assert.deepEqual(catalogSkills(catalog([], "$", commands), [{ name: "plan" }]), [
    { name: "plan", invocation: "$plan", source: "Codevisor", hint: "" }
  ])
})

test("each side of an alias must be a safe bounded token in the catalog prefix", () => {
  for (const token of [
    "",
    "../file",
    "/review",
    "two words",
    "bad\nname",
    "item..two",
    "item:",
    "bearer-token",
    "item:secret",
    "a\u200bb",
    "<codevisor-event>",
    "work.".repeat(19) + "ab"
  ]) {
    assert.deepEqual(catalogSkills(catalog([{ ...review, name: token }])), [])
    assert.deepEqual(catalogSkills(catalog([{ ...review, invocation: "/" + token }])), [])
    assert.deepEqual(catalogSkills(undefined, [{ name: token }]), [])
  }
  for (const invocation of [undefined, null, 4, {}, "review", "$review", "/review extra"])
    assert.deepEqual(catalogSkills(catalog([{ ...review, invocation }])), [])
})

test("a missing catalog supports project-only choices while invalid or hidden inputs fail closed", () => {
  const extra = [{ name: "publish", source: "codevisor" }]
  const projectOnly = [{ name: "publish", invocation: "/publish", hint: "", source: "Codevisor" }]
  assert.deepEqual(catalogSkills(undefined, extra), projectOnly)
  assert.deepEqual(sessionSkills({ session }, extra), projectOnly)
  const skills = catalog([review])
  for (const invalid of [
    null,
    {},
    { ...skills, invocationPrefix: "!" },
    { ...skills, metadata: { hidden: true } },
    { ...skills, commands: [null] },
    { ...skills, commands: Array(1025).fill("command") }
  ])
    assert.deepEqual(catalogSkills(invalid, extra), [])
  for (const page of [
    {},
    { session, hidden: true },
    { session: { origin: "other" } },
    { session: { ...session, _meta: { private: true } } }
  ])
    assert.deepEqual(sessionSkills({ ...page, skills }, extra), [])
})

test("only public skill fields and verified descriptions reach the picker", () => {
  const rows = [
    null,
    { ...review, source: "unknown" },
    { ...review, command: true },
    { ...review, hidden: true },
    { ...review, metadata: { private: true } },
    { ...review, visible: false }
  ]
  for (const row of rows) assert.deepEqual(catalogSkills(catalog([row])), [])
  assert.deepEqual(
    catalogSkills(undefined, [
      null,
      { name: "lint", _meta: { hidden: true } },
      { name: "style", invocation: "/other" },
      { name: "docs", source: "unknown" }
    ]),
    []
  )
  for (const description of ["<codevisor-quote>", "Private details", "Review ".repeat(30), 1]) {
    const native = { ...review, description, path: "/tmp/example" }
    assert.deepEqual(catalogSkills(catalog([native])), [
      { name: "Review", invocation: "/review", source: "Project", hint: "" }
    ])
  }
})

test("project lookup uses only scoped query IDs and returns Codevisor rows for both builtin values", async () => {
  const paths = []
  const get = (path, signal) => {
    paths.push(path)
    assert.ok(signal instanceof AbortSignal)
    return {
      skills: [
        { name: "docs", builtin: true, description: "Read docs.", path: "/tmp/docs" },
        { name: "style", builtin: false, description: "<codevisor-event>" },
        { name: "blocked", builtin: false, meta: { hidden: true } },
        { name: "lint", builtin: true, invocation: "/help" },
        { name: "build", builtin: false, command: true },
        { name: "invalid", builtin: 1 },
        { name: "bad name", builtin: true }
      ]
    }
  }
  for (const route of [
    undefined,
    {},
    { id: "alone" },
    { projectId: "a/b" },
    { projectId: "one", id: "s&t" }
  ]) {
    assert.deepEqual(await projectSkills(get, route), [
      { name: "docs", source: "codevisor", description: "Read docs." },
      { name: "style", source: "codevisor", description: "" }
    ])
  }
  assert.deepEqual(paths, [
    "composer-skills",
    "composer-skills",
    "composer-skills",
    "composer-skills?projectId=a%2Fb",
    "composer-skills?projectId=one&sessionId=s%26t"
  ])
})

test("malformed, private and oversized project responses do not become fallback catalogs", async () => {
  const oversized = Array.from({ length: 2049 }, () => ({ ...review }))
  for (const response of [
    null,
    { skills: {} },
    { skills: [], private: true },
    { skills: oversized }
  ])
    await assert.rejects(
      projectSkills(() => response, {}),
      /Skills unavailable/
    )
  assert.deepEqual(catalogSkills(catalog(oversized), [{ name: "style" }]), [])
  assert.deepEqual(catalogSkills(catalog([review]), oversized), [])
})

test("2048 choices and compact fit by shedding hints before skills, counting escaped UTF-8", () => {
  const description = 'Read "résumé" now. '.repeat(8).trim()
  const native = Array.from({ length: 2048 }, (_, index) => ({
    name: "tool-" + index,
    invocation: "/tool-" + index,
    description,
    source: "project"
  }))
  const skills = catalog(native, "/", ["compact"])
  const choices = sessionSkills({ session, skills })
  assert.equal(choices.length, 2049)
  assert.equal(choices[0].command, true)
  assert.equal(choices[1].hint, description)
  assert.equal(choices.at(-1).hint, "")
  assert.equal(leadingSkill("/tool-999", choices)?.name, "tool-999")
  assert.deepEqual(
    sessionSkills({ session, skills: { ...skills, skills: native.toReversed() } }),
    choices
  )
  assert.ok(
    Buffer.byteLength(JSON.stringify({ route: "@skills:example", ok: true, skills: choices })) <
      480 * 1024
  )
})

test("oversized combined catalogs retain native choices before additional entries", () => {
  const suffix = ".module".repeat(12)
  const native = Array.from({ length: 1024 }, (_, index) => {
    const name = "z-" + index + suffix
    return { name, invocation: "/" + name, source: "project" }
  })
  const extra = Array.from({ length: 2048 }, (_, index) => ({ name: "a-" + index + suffix }))
  const choices = catalogSkills(catalog(native), extra)
  assert.equal(choices.filter((entry) => entry.source === "Project").length, native.length)
  assert.ok(choices.length > native.length)
  assert.ok(Buffer.byteLength(JSON.stringify(choices)) < 480 * 1024)
})

test("Muse offers its native plan skill and display names independently of chat mode commands", () => {
  const skills = catalog([
    { name: "plan", invocation: "/plan" },
    { name: "Review changes", invocation: "/review" },
    { name: "Review\nfiles", invocation: "/files" },
    { name: "Review <hidden>", invocation: "/hidden" }
  ])
  const page = { session: { ...session, harnessId: "muse-code" }, skills }
  const expected = [
    { name: "plan", invocation: "/plan", source: "", hint: "" },
    { name: "Review changes", invocation: "/review", source: "", hint: "" }
  ]
  assert.deepEqual(sessionSkills(page), expected)
  assert.deepEqual(catalogSkills(skills, [{ name: "plan" }], "muse-code"), expected)
  assert.deepEqual(sessionSkills({ session, skills }), [])
  skills.commands.push("/plan")
  assert.deepEqual(sessionSkills(page), expected.slice(1))
  assert.deepEqual(catalogSkills(undefined, [{ name: "plan" }], "muse-code"), [])
})

import assert from "node:assert/strict"
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const project = "aa7a394c-fe11-49c9-85c2-02d426d269fe"
const choice = ["--harness", "studio", "--model", "lab/spark", "--effort", "max"]

const request = (args, fd = -1) => JSON.parse(frameInput(args, {}, fd))

function frame(t) {
  const dir = mkdtempSync(join(tmpdir(), "project-frame-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const args = ["--worktree", "--output", join(dir, "frame.png")]
  return (...flags) => frameOptions([...args, ...flags], local)
}

test("a selected project opens New Chat without implicitly opening a picker", (t) => {
  const options = frame(t)
  const plain = request(options())
  const selected = request(options("--project", project))
  assert.deepEqual(selected, { ...plain, project })
  assert.deepEqual(request(options("--locations", `--project=${project}`)), {
    ...selected,
    locations: true
  })
})

test("each New Chat picker keeps the selected project, draft, model and variants", (t) => {
  const options = frame(t)
  const draft = "  First line\nSecond line\n"
  const display = ["--hide-sidebar", "--dark", "--size=960x640", "--scale=2", "--timings"]
  const variants = ["--variant=640x520", "--variant", "880x620@1x:light"]
  for (const picker of ["projects", "models", "locations"]) {
    const selected = options(
      `--${picker}`,
      `--project=${project.toUpperCase()}`,
      "--draft-stdin",
      ...choice,
      ...display,
      ...variants,
      "--no-build"
    )
    assert.equal(selected.build, false)
    const input = selected.spec.output + ".txt"
    writeFileSync(input, draft)
    const fd = openSync(input, "r")
    try {
      assert.deepEqual(request(selected, fd), {
        ...request(options(...display, ...variants)),
        project: project.toUpperCase(),
        [picker]: true,
        launch: { harness: "studio", model: "lab/spark", effort: "max" },
        draft
      })
    } finally {
      closeSync(fd)
    }
  }
})

test("the CLI requires a single hyphenated project UUID and at most one picker", (t) => {
  const options = frame(t)
  const select = (...extra) => options("--project", project, ...extra)
  assert.throws(() => options("--project"), /--project/)
  for (const id of [
    "",
    "Garden",
    " " + project,
    project.replaceAll("-", ""),
    `{${project}}`,
    `urn:uuid:${project}`,
    project.slice(0, -1) + "g"
  ]) {
    assert.throws(() => options("--project", id), /UUID for --project/)
  }
  assert.throws(() => options("--locations"), /--locations requires --project/)
  assert.throws(() => select("--locations=false"), /--locations/)
  assert.throws(() => select("--locations", "--locations"), /--locations once/)
  assert.throws(() => select("--models", "--projects"), /--projects .*--models/)
  for (const picker of ["--models", "--projects"]) {
    assert.throws(() => select(picker, "--locations"), new RegExp(`--locations .*${picker}`))
  }
  for (const picker of [[], ["--models"], ["--projects"], ["--locations"]]) {
    assert.throws(() => select(...picker, `--project=${project}`), /--project once/)
    assert.throws(() => select(...picker, "--worktree"), /--worktree once/)
    assert.throws(() => select(...picker, "--effort", "max"), /--harness .*--model/)
  }
})

test("project and location frames reject other views before loading their inputs", (t) => {
  const options = frame(t)
  for (const [flag, ...values] of [
    ["--tab", project],
    ["--tab", "file:" + project],
    ["--tab", "archive:" + project],
    ["--bots"],
    ["--thread", project],
    ["--palette"],
    ["--rename"],
    ["--opening", "--draft-stdin", ...choice],
    ["--attachment", "missing.png"],
    ["--lightbox"],
    ["--sidebar-drawer", "--size", "640x600"],
    ["--info"],
    ["--inspector"],
    ["--preview"],
    ["--worked", project],
    ["--tools"],
    ["--above-bottom", "0"],
    ["--layout", "missing.json"]
  ]) {
    const select = (...extra) => options(flag, ...values, "--project", project, ...extra)
    assert.throws(() => select(), new RegExp(`--project .*${flag}`))
    assert.throws(() => select("--locations"), new RegExp(`--locations .*${flag}`))
  }
})

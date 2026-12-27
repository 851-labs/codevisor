import assert from "node:assert/strict"
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const project = "aa7a394c-fe11-49c9-85c2-02d426d269fe"
const model = ["--harness", "studio", "--model", "lab/Spark-1.3"]

function frame(t) {
  const dir = mkdtempSync(join(tmpdir(), "parameter-frame-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const output = join(dir, "frame.png")
  return (...flags) => frameOptions(["--worktree", "--output", output, ...flags], local)
}

function requestWithDraft(options, draft) {
  const input = options.spec.output + ".txt"
  writeFileSync(input, draft)
  const fd = openSync(input, "r")
  try {
    return JSON.parse(frameInput(options, {}, fd))
  } finally {
    closeSync(fd)
  }
}

test("only --parameters requests the parameter picker for an explicit New Chat model", (t) => {
  const options = frame(t)
  const plain = options(...model)
  assert.equal(Object.hasOwn(plain.spec, "parameters"), false)
  const selected = JSON.parse(frameInput(options(...model, "--parameters"), {}, -1))
  assert.equal(selected.parameters, true)
  assert.deepEqual(selected.launch, { harness: "studio", model: "lab/Spark-1.3" })
  assert.equal(Object.hasOwn(selected, "models"), false)
})

test("parameter frames keep the project, effort and stdin draft across display variants", (t) => {
  const options = frame(t)(
    "--parameters",
    `--project=${project}`,
    "--draft-stdin",
    ...model,
    "--effort=max",
    "--hide-sidebar",
    "--size=960x640",
    "--scale=2",
    "--dark",
    "--timings",
    "--variant=640x520",
    "--variant",
    "880x620@1x:light",
    "--no-build"
  )
  assert.equal(options.build, false)
  const draft = "  First line\nSecond line\n"
  assert.partialDeepStrictEqual(requestWithDraft(options, draft), {
    parameters: true,
    project,
    launch: { harness: "studio", model: "lab/Spark-1.3", effort: "max" },
    draft,
    sidebar: false,
    dark: true,
    timings: true,
    width: 960,
    height: 640,
    scale: 2,
    variants: [
      { width: 640, height: 520, scale: 2, dark: true },
      { width: 880, height: 620, scale: 1, dark: false }
    ]
  })
})

test("--parameters requires one worktree, one model choice and no repeated switches", (t) => {
  const options = frame(t)
  assert.throws(() => frameOptions([...model, "--parameters"], local), /--worktree/)
  for (const choice of [[], ["--harness=studio"], ["--model=spark"], ["--effort=max"]]) {
    assert.throws(() => options("--parameters", ...choice), /--parameters.*--harness.*--model/)
  }
  assert.throws(() => options(...model, "--parameters=false"), /--parameters/)
  const select = (...flags) => options(...model, "--parameters", ...flags)
  assert.throws(() => select("--project=Garden"), /UUID for --project/)
  assert.throws(() => select("--effort=very high"), /ID .*--effort/)
  for (const flag of ["--worktree", "--parameters", "--harness=other", "--model=other"]) {
    assert.throws(() => select(flag), new RegExp(`${flag.split("=")[0]} once`))
  }
  for (const flag of [`--project=${project}`, "--effort=max", "--draft-stdin"]) {
    assert.throws(() => select(flag, flag), new RegExp(`${flag.split("=")[0]} once`))
  }
})

test("parameter frames reject competing views before reading any additional inputs", (t) => {
  const options = frame(t)
  for (const [flag, ...values] of [
    ["--models"],
    ["--projects"],
    ["--locations", "--project", project],
    ["--tab", project],
    ["--tab", "file:" + project],
    ["--tab", "archive:" + project],
    ["--bots"],
    ["--thread", project],
    ["--palette"],
    ["--rename"],
    ["--opening", "--draft-stdin"],
    ["--attachment", "missing.png"],
    ["--lightbox"],
    ["--sidebar-drawer", "--size=640x600"],
    ["--info"],
    ["--inspector"],
    ["--preview"],
    ["--worked", project],
    ["--tools"],
    ["--above-bottom", "0"],
    ["--layout", "missing.json"]
  ]) {
    const select = () => options(flag, ...values, ...model, "--parameters")
    assert.throws(select, new RegExp(`--parameters .*${flag}`))
  }
})

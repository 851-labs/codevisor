import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const pane = "aa7a394c-fe11-49c9-85c2-02d426d269fe"
const variants = ["--variant", "719x480", "--variant=420x320@1x:light"]
const rendererPlatforms = { skip: !["darwin", "linux"].includes(process.platform) }

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "frame-variants-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, "frame.png")
  const args = ["--worktree", "--output", output, ...variants]
  const options = (...flags) => frameOptions([...args, ...flags], local)
  return { directory, output, args, options }
}

test("repeated variants preserve the selected worktree view", (t) => {
  const { options } = fixture(t)
  for (const [flags, view] of [
    [["--projects"], { projects: true }],
    [["--models"], { models: true }],
    [["--tab", `archive:${pane}`], { archive: pane }],
    [["--tab", `file:${pane}`, "--rename"], { file: pane, rename: true }],
    [["--bots", "--palette"], { bots: true, palette: true }],
    [["--tab", pane, "--info"], { tab: pane, info: true }]
  ]) {
    const request = JSON.parse(frameInput(options(...flags), {}, -1))
    assert.partialDeepStrictEqual(request, view)
    assert.equal(request.variants.length, 2)
  }
})

test("variant preflight uses the selected Bots drawer and base image", (t) => {
  const { options } = fixture(t)
  const drawer = (...flags) =>
    options("--bots", "--thread", pane, "--sidebar-drawer", "--size=640x600", "--scale=2", ...flags)

  const { spec } = drawer()
  assert.partialDeepStrictEqual(spec, { bots: true, thread: pane, sidebarDrawer: true })
  assert.equal(spec.variants[0].width, 719)
  assert.equal(spec.variants[0].scale, 2)
  assert.throws(() => drawer("--variant=720x480"), /--sidebar-drawer.*720/)
  assert.throws(() => drawer("--variant=640x600"), /Duplicate --variant/)
})

test("variants leave worktree, single-use flag and view restrictions intact", (t) => {
  const { args, options } = fixture(t)
  assert.throws(() => frameOptions(args.slice(1), local), /--worktree/)
  assert.throws(() => frameOptions(args, undefined), /--worktree/)
  assert.throws(() => options("--projects", "--dark", "--dark"), /--dark once/)
  assert.throws(() => options("--tab", pane, "--rename", "--info"), /--rename .*--info/)
  assert.throws(() => options("--tab", `archive:${pane}`, "--tab", pane), /one --tab/)
  assert.throws(() => options("--palette", "--draft-stdin"), /--palette .*--draft-stdin/)
})

function render({ directory, args }, draft, status) {
  const renderer = `#!/bin/sh
cat >> request.json
echo unrequested.png
exit ${status}
`
  writeFileSync(join(directory, "dimensions.json"), "{}")
  writeFileSync(join(directory, "desktop-frame"), renderer, { mode: 0o700 })

  const moduleUrl = new URL("../dev-frame.mjs", import.meta.url)
  const program = `
    import { renderFrame } from ${JSON.stringify(moduleUrl.href)}
    renderFrame(process.argv.slice(1), ${JSON.stringify(local)}, process.cwd(), "./desktop")
  `
  const flags = [...args, "--projects", "--draft-stdin", "--size=960x638", "--scale=2", "--dark"]
  const argv = ["--input-type=module", "-e", program, "--", "--no-build", ...flags]
  return spawnSync(process.execPath, argv, {
    cwd: directory,
    env: { PATH: "/usr/bin:/bin" },
    input: draft,
    encoding: "utf8"
  })
}

test(
  "one project draft reaches the renderer and only preflighted paths are printed on success",
  rendererPlatforms,
  (t) => {
    const frame = fixture(t)
    const { directory, output } = frame
    writeFileSync(join(directory, "frame-500x400-1x-light.png"), "unrelated")
    const draft = "  first line\n🐚 second line\n"

    const result = render(frame, draft, 0)
    assert.equal(result.status, 0, result.stderr)
    const first = join(directory, "frame-719x480-2x-dark.png")
    const second = join(directory, "frame-420x320-1x-light.png")
    assert.equal(result.stdout, `${output}\n${first}\n${second}\n`)

    const request = JSON.parse(readFileSync(join(directory, "request.json"), "utf8"))
    assert.partialDeepStrictEqual(request, {
      projects: true,
      draft,
      dimensions: {},
      width: 960,
      height: 638,
      scale: 2,
      dark: true,
      output
    })
    assert.deepEqual(request.variants, [
      { width: 719, height: 480, scale: 2, dark: true, output: first },
      { width: 420, height: 320, scale: 1, dark: false, output: second }
    ])
  }
)

test("renderer failures list no output paths", rendererPlatforms, (t) => {
  const result = render(fixture(t), "draft", 1)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Could not render the worktree frame/)
  assert.equal(result.stdout, "")
})

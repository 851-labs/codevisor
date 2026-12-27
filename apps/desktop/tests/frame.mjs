import assert from "node:assert/strict"
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameBinary, frameInput, frameOptions, renderFrame } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const tab = "aa7a394c-fe11-49c9-85c2-02d426d269fe"

function paths(t) {
  const path = mkdtempSync(join(tmpdir(), "ui-frame-"))
  t.after(() => rmSync(path, { force: true, recursive: true }))
  return [path, join(path, "out.png")]
}

test(
  "interactive UI runs and frame renders retain the same build across unrelated Cargo launches",
  {
    skip: !["darwin", "linux"].includes(process.platform)
  },
  (t) => {
    const [dir] = paths(t)
    const binary = join(dir, "desktop")
    const install = (content) => {
      writeFileSync(binary + ".fresh", content)
      renameSync(binary + ".fresh", binary)
    }
    install("client")
    assert.throws(() => frameBinary(binary), /prepare the renderer/)
    const shared = frameBinary(binary, () => install("first UI build"))
    assert.equal(
      frameBinary(binary, () => {}),
      shared
    )
    install("client")
    assert.equal(readFileSync(frameBinary(binary), "utf8"), "first UI build")
    assert.throws(
      () =>
        frameBinary(binary, () => {
          throw new Error("interrupted")
        }),
      /interrupted/
    )
    assert.equal(readFileSync(shared, "utf8"), "first UI build")
    assert.equal(
      frameBinary(binary, () => install("second UI build")),
      shared
    )
    assert.equal(readFileSync(shared, "utf8"), "second UI build")
    rmSync(shared)
    symlinkSync(binary, shared)
    assert.throws(() => frameBinary(binary), /prepare the renderer/)
  }
)

function draftRequest(t) {
  const [dir, out] = paths(t)
  const input = join(dir, "stdin")
  return (bytes, ...flags) => {
    const options = frameOptions(["--worktree", "--output", out, "--draft-stdin", ...flags], local)
    writeFileSync(input, bytes)
    const fd = openSync(input, "r")
    try {
      return JSON.parse(frameInput(options, {}, fd))
    } finally {
      closeSync(fd)
    }
  }
}

test("frames default to a fresh worktree New Chat with bounded dimensions", (t) => {
  const [, out] = paths(t)
  const args = ["--worktree", "--output", out]
  const ordinary = frameOptions(args, local)
  assert.equal(Object.hasOwn(JSON.parse(frameInput(ordinary, {}, -1)), "draft"), false)
  const file = frameOptions([...args, "--tab", "file:" + tab, "--inspector"], local)
  assert.equal(file.spec.file, tab)
  assert.equal(file.spec.tab, undefined)
  assert.equal(file.spec.inspector, true)
  assert.equal(
    frameOptions([...args, "--tab", "file:" + tab, "--preview"], local).spec.preview,
    true
  )
  assert.deepEqual(ordinary, {
    build: true,
    layout: undefined,
    spec: {
      port: 48923,
      pid: 27,
      bootId: "this-run",
      tab: undefined,
      worked: undefined,
      tools: false,
      aboveBottom: 0,
      sidebar: true,
      inspector: false,
      dark: false,
      width: 1280,
      height: 820,
      scale: 1,
      output: out
    }
  })
  const chat = ["--tab", tab, "--worked", tab, "--tools", "--above-bottom", "140"]
  const display = ["--inspector", "--dark", "--timings", "--hide-sidebar", "--no-build"]
  const layout = ["--scale", "2", "--layout", out + ".json", "--size", "980x670"]
  const tweaked = frameOptions([...args, ...chat, ...display, ...layout], local)
  assert.deepEqual(tweaked, {
    build: false,
    layout: out + ".json",
    spec: {
      port: 48923,
      pid: 27,
      bootId: "this-run",
      tab,
      worked: tab,
      tools: true,
      aboveBottom: 140,
      sidebar: false,
      inspector: true,
      dark: true,
      timings: true,
      width: 980,
      height: 670,
      scale: 2,
      output: out
    }
  })
})

test("a tool result selects one decimal position in one chat's grouped activity", (t) => {
  const [, out] = paths(t)
  const turn = "7267a7f6-83cf-485b-b134-e5c41b88da77"
  const options = (...flags) => frameOptions(["--worktree", "--output", out, ...flags], local)
  const chat = ["--tab", tab, "--worked", turn, "--tools", "--above-bottom", "140"]
  const selected = [...chat, "--tool-result", "1"]
  const expected = { tab, worked: turn, tools: true, toolResult: 1, aboveBottom: 140 }
  assert.partialDeepStrictEqual(JSON.parse(frameInput(options(...selected), {}, -1)), expected)
  assert.equal(options(...chat, "--tool-result=64").spec.toolResult, 64)
  for (const value of ["", "0", "01", "-1", "+1", "1.0", "1e1", " 1", "65", "999"]) {
    assert.throws(() => options(...chat, `--tool-result=${value}`), /--tool-result/)
  }
  for (const duplicate of [`--tab=${turn}`, `--worked=${tab}`, "--tools", "--tool-result=2"]) {
    assert.throws(() => options(...selected, duplicate), /once|one --tab/)
  }
  for (const partial of [["--tools"], ["--worked", turn]]) {
    assert.throws(() => options("--tab", tab, ...partial, "--tool-result=1"), /--worked .*--tools/)
  }
})

test("Info requires one tab and preserves file preview and chat reading controls", (t) => {
  const [, output] = paths(t)
  const request = (...flags) => {
    const options = frameOptions(["--worktree", "--output", output, ...flags], local)
    return JSON.parse(frameInput(options, {}, -1))
  }
  const chat = ["--tab", tab, "--above-bottom", "140"]
  const file = ["--tab", "file:" + tab, "--preview"]
  for (const target of [chat, file]) {
    const ordinary = request(...target)
    assert.equal(ordinary.inspector, false)
    assert.deepEqual(request(...target, "--info"), { ...ordinary, info: true })
  }
  assert.throws(() => request("--info"), /--info .*--tab/)
  assert.throws(() => request(...chat, "--tab", tab, "--info"), /--info .*--tab/)
  assert.throws(() => request(...chat, "--info", "--worktree"), /--worktree once/)
  assert.throws(() => request(...chat, "--info", "--info"), /--info once/)
  assert.throws(() => request(...chat, "--info=false"), /--info/)
  assert.throws(() => request(...chat, "--info", "--preview"), /Markdown file/)
  assert.throws(() => request(...file, "--inspector", "--info"), /--info .*--inspector/)
})

test("compact frames opt into the sidebar drawer independently of display scale", (t) => {
  const [, out] = paths(t)
  const compact = ["--size", "719x670", "--scale", "2", "--dark"]
  const request = (...flags) => {
    const options = frameOptions(["--worktree", "--output", out, ...compact, ...flags], local)
    return JSON.parse(frameInput(options, {}, -1))
  }
  assert.equal(Object.hasOwn(request(), "sidebarDrawer"), false)
  assert.throws(() => request("--sidebar-drawer=false"), /--sidebar-drawer/)
  const fresh = request("--sidebar-drawer")
  assert.equal(fresh.sidebarDrawer, true)
  assert.equal(fresh.sidebar, true)
  assert.equal(fresh.inspector, false)
  assert.equal(fresh.width, 719)
  assert.equal(fresh.scale, 2)
  assert.equal(fresh.dark, true)

  const file = request("--tab", "file:" + tab, "--preview", "--sidebar-drawer")
  assert.equal(file.file, tab)
  assert.equal(file.preview, true)
  assert.equal(file.sidebarDrawer, true)

  const read = draftRequest(t)
  const draft = "  Draft\nSecond line\n"
  for (const id of [undefined, tab]) {
    const target = id ? ["--tab", id] : []
    const chat = read(draft, ...compact, "--sidebar-drawer", ...target)
    assert.equal(chat.tab, id)
    assert.equal(chat.draft, draft)
    assert.equal(chat.sidebarDrawer, true)
  }
})

test("the sidebar drawer requires one explicit request and a compact, unobstructed frame", (t) => {
  const [, out] = paths(t)
  const options = (...flags) =>
    frameOptions(["--worktree", "--output", out, "--sidebar-drawer", ...flags], local)
  assert.throws(() => options(), /--sidebar-drawer .*720/)
  assert.throws(() => options("--size", "720x670"), /--sidebar-drawer .*720/)

  const compact = ["--size", "420x320"]
  assert.equal(options(...compact).spec.sidebarDrawer, true)
  assert.throws(() => options(...compact, "--sidebar-drawer"), /--sidebar-drawer once/)
  assert.throws(() => options(...compact, "--hide-sidebar"), /--sidebar-drawer .*--hide-sidebar/)
  assert.throws(
    () => options(...compact, "--tab", tab, "--inspector"),
    /--sidebar-drawer .*--inspector/
  )
  assert.throws(() => options(...compact, "--models"), /--sidebar-drawer .*--models/)
})

test("draft stdin preserves multiline text with New Chat choices or chat controls", (t) => {
  const read = draftRequest(t)
  const draft = '\uFEFF  🐚\tfirst\r\n\n/plan "two"  \n'
  const launch = read(draft, "--harness", "studio", "--model", "spark", "--effort", "max")
  assert.equal(launch.draft, draft)
  assert.deepEqual(launch.launch, { harness: "studio", model: "spark", effort: "max" })

  const chat = read(draft, "--tab", tab, "--inspector", "--above-bottom", "140")
  assert.equal(chat.tab, tab)
  assert.equal(chat.inspector, true)
  assert.equal(chat.aboveBottom, 140)
  assert.equal(chat.draft, draft)
})

test("draft stdin enforces byte limits and rejects malformed text without echoing it", (t) => {
  const read = draftRequest(t)
  const full = "🐚".repeat(4096)
  assert.equal(read(full).draft, full)
  assert.throws(() => read(full + "a"), /16384 bytes/)
  assert.throws(() => read(""), /1 to 16384 bytes/)
  for (const tail of [[0], [0xc0, 0x80], [0xed, 0xa0, 0x80], [0xf0, 0x9f]]) {
    const bytes = Buffer.concat([Buffer.from("private"), Buffer.from(tail)])
    assert.throws(
      () => read(bytes),
      (error) => {
        assert.match(error.message, /UTF-8/)
        assert.doesNotMatch(error.message, /private/)
        return true
      }
    )
  }
})

test("draft input rejects inline text, duplicates, files and conflicting targets", (t) => {
  const [, out] = paths(t)
  const options = (...flags) => frameOptions(["--worktree", "--output", out, ...flags], local)
  for (const flags of [
    ["--draft-stdin=private"],
    ["--draft-stdin", "private"],
    ["--draft", "private"],
    ["--draft-stdin", "--draft-stdin"],
    ["--draft-stdin", "--tab", "file:" + tab],
    ["--draft-stdin", "--tab", "file:" + tab, "--tab", tab],
    ["--draft-stdin", "--preview"]
  ]) {
    assert.throws(
      () => options(...flags),
      (error) => {
        assert.match(error.message, /--draft-stdin/)
        assert.doesNotMatch(error.message, /private/)
        return true
      }
    )
  }
  assert.throws(() => options("--draft-stdin", "--inspector"), /needs --tab/)
  assert.throws(() => options("--draft-stdin", "--worked", tab), /chat tab/)
  assert.throws(
    () => options("--draft-stdin", "--tab", tab, "--harness", "studio", "--model", "spark"),
    /New Chat/
  )
})

test("New Chat forwards exact discovery IDs and only requests effort when supplied", (t) => {
  const [, out] = paths(t)
  const args = ["--worktree", "--output", out, "--harness", "studio", "--model", "lab/spark-1.3"]
  const choice = { harness: "studio", model: "lab/spark-1.3" }
  assert.deepEqual(frameOptions(args, local).spec.launch, choice)

  const { spec } = frameOptions([...args, "--hide-sidebar", "--effort", "max"], local)
  assert.equal(spec.sidebar, false)
  assert.deepEqual(spec.launch, { ...choice, effort: "max" })
  assert.equal(Object.hasOwn(spec, "models"), false)

  const chooser = frameOptions([...args, "--models"], local)
  assert.equal(chooser.spec.models, true)
  assert.deepEqual(chooser.spec.launch, choice)
})

test("New Chat pickers open independently of the model choice and draft", (t) => {
  const [, out] = paths(t)
  const read = draftRequest(t)
  const text = "  First line\nSecond line\n"
  const pair = ["--harness", "studio", "--model", "lab/spark-1.3"]
  for (const picker of ["models", "projects"]) {
    const flag = `--${picker}`
    const options = frameOptions(["--worktree", "--output", out, flag], local)
    const request = JSON.parse(frameInput(options, {}, -1))
    assert.equal(request[picker], true)
    assert.equal(Object.hasOwn(request, "launch"), false)
    assert.equal(Object.hasOwn(request, "draft"), false)

    const draft = read(text, flag)
    assert.equal(draft[picker], true)
    assert.equal(draft.draft, text)
    assert.equal(Object.hasOwn(draft, "launch"), false)

    const selected = read(text, ...pair, flag, "--effort", "max")
    assert.equal(selected[picker], true)
    assert.equal(selected.draft, text)
    assert.deepEqual(selected.launch, { harness: "studio", model: "lab/spark-1.3", effort: "max" })
  }
})

test("New Chat rejects incomplete, repeated or invalid choices and tab controls", (t) => {
  const [, out] = paths(t)
  const options = (...flags) => frameOptions(["--worktree", "--output", out, ...flags], local)
  const pair = ["--harness", "studio", "--model", "spark"]
  for (const flags of [
    ["--harness", "studio"],
    ["--model", "spark"],
    ["--effort", "max"],
    ["--model", "spark", "--effort", "max"]
  ]) {
    for (const picker of [[], ["--models"], ["--projects"]]) {
      assert.throws(() => options(...picker, ...flags), /--harness .*--model/)
    }
  }
  for (const flag of ["--harness", "--model", "--effort"]) {
    const selected = [...pair, "--effort", "max"]
    assert.throws(() => options(...selected, flag, "other"), /one nonempty ID/)
    for (const id of ["", "a b", "a\u0000b", "a".repeat(513)]) {
      const invalid = selected.with(selected.indexOf(flag) + 1, id)
      assert.throws(() => options(...invalid), /one nonempty ID/)
    }
  }
  for (const target of [tab, "file:" + tab]) {
    assert.throws(() => options(...pair, "--tab", target), /New Chat/)
    assert.throws(() => options("--models", "--tab", target), /--models .*--tab/)
  }
  for (const flags of [
    ["--preview"],
    ["--inspector"],
    ["--worked", tab],
    ["--tools"],
    ["--above-bottom", "0"]
  ]) {
    assert.throws(() => options(...pair, ...flags))
    assert.throws(() => options("--models", ...flags))
  }
})

test("custom frame layouts reject directories and oversized inputs before building", (t) => {
  const [dir, out] = paths(t)
  const large = join(dir, "large.json")
  writeFileSync(large, " ".repeat(4097))
  for (const layout of [dir, large]) {
    const args = ["--worktree", "--output", out, "--layout", layout]
    assert.throws(() => renderFrame(args, local, dir, "client", assert.fail), /small layout/)
  }
})

test("frames require explicit use of this checkout and never overwrite existing files", (t) => {
  const [, out] = paths(t)
  const args = ["--worktree", "--output", out]
  assert.throws(() => frameOptions(args, undefined))
  assert.throws(() => frameOptions(args.slice(1), local))
  for (const bad of [
    ["--server", "https://example.invalid"],
    ["--profile", "default"],
    ["--tab", "../x"],
    ["--tab", "file:../x"],
    ["--tab", tab, "--preview"],
    ["--tab", "file:" + tab, "--worked", tab],
    ["--tab", "file:" + tab, "--above-bottom", "0"],
    ["--tab", tab, "--worked", "wrong"],
    ["--worked", tab],
    ["--tab", tab, "--tools"],
    ["--above-bottom", "100"],
    ["--tab", tab, "--above-bottom", "4097"],
    ["--tab", tab, "--above-bottom", "8e2"],
    ["--inspector"],
    ["--size", "13000x100"],
    ["--size", "419x315"],
    ["--scale", "1.5"],
    ["--output", out + ".jpg"]
  ]) {
    assert.throws(() => frameOptions([...args, ...bad], local))
  }
  writeFileSync(out, "original")
  assert.throws(() => frameOptions(args, local))
})

test(
  "no-build cannot launch an ordinary GUI binary",
  { skip: process.platform === "win32" },
  (t) => {
    const [cwd, out] = paths(t)
    writeFileSync(join(cwd, "dimensions.json"), "{}")
    const binary = join(cwd, "client")
    writeFileSync(binary, "unprepared")
    assert.throws(
      () =>
        renderFrame(["--worktree", "--no-build", "--output", out], local, cwd, binary, () =>
          assert.fail("unexpected build")
        ),
      /prepare the renderer/
    )
  }
)

test("the opening state needs a New Chat draft and a chosen model", (t) => {
  const [, output] = paths(t)
  const render = (...flags) =>
    frameOptions(["--worktree", "--output", output, "--opening", ...flags], local)
  const selected = ["--harness", "studio", "--model", "small"]
  const valid = ["--draft-stdin", ...selected]
  assert.equal(render(...valid).spec.opening, true)
  assert.throws(() => render(...selected))
  assert.throws(() => render("--draft-stdin"))
  for (const flags of [["--models"], ["--opening"], ["--tab", tab]]) {
    assert.throws(() => render(...valid, ...flags))
  }
})

test("attachment-only opening frames select one local image without reading stdin", (t) => {
  const [dir, output] = paths(t)
  const image = join(dir, "input.jpg")
  writeFileSync(image, "local")
  const render = (...flags) => frameOptions(["--worktree", "--output", output, ...flags], local)
  const selected = ["--opening", "--harness", "studio", "--model", "small"]
  const attach = ["--attachment", image]
  const frame = render(...selected, ...attach, "--lightbox")
  assert.equal(frame.spec.attachment, image)
  assert.equal(frame.spec.lightbox, true)
  assert.equal(JSON.parse(frameInput(frame, {}, -1)).draft, undefined)

  const drawer = ["--size", "540x670", "--sidebar-drawer"]
  assert.equal(render(...selected, ...attach, ...drawer).spec.sidebarDrawer, true)
  assert.throws(
    () => render(...selected, ...attach, "--lightbox", ...drawer),
    /--sidebar-drawer .*--lightbox/
  )

  assert.equal(render(...attach).spec.attachment, image)
  assert.throws(() => render(...attach, "--tab", tab))
  assert.throws(() => render(...attach, ...attach))
  assert.throws(() => render(...attach, "--lightbox"))
  assert.throws(() => render(...selected, "--draft-stdin", "--lightbox"))
  assert.throws(() => render(...selected, ...attach, "--lightbox", "--lightbox"))
})

test(
  "frame attachment validation rejects redirected, empty, missing and oversized input",
  {
    skip: !["darwin", "linux"].includes(process.platform)
  },
  (t) => {
    const [dir, output] = paths(t)
    const file = join(dir, "local.png")
    const link = join(dir, "copy.png")
    const rejected = (path) =>
      assert.throws(
        () => frameOptions(["--worktree", "--output", output, "--attachment", path], local),
        /PNG or JPEG/
      )
    rejected(file)
    writeFileSync(file, "")
    rejected(file)
    writeFileSync(file, "image")
    symlinkSync(file, link)
    rejected(link)
    writeFileSync(file, Buffer.alloc(8 * 1024 * 1024 + 1))
    rejected(file)
  }
)

import assert from "node:assert/strict"
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { frameData, publishFrame } from "./frame.mjs"
import { launchPacket } from "./typography.mjs"

test("frame publication rechecks the server after rendering and never replaces a file", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "blood-frame-test-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = relative(process.cwd(), join(directory, "out.png"))
  let rendered = false
  const render = (file) => {
    assert.equal(isAbsolute(file), true)
    assert.equal(existsSync(output), false)
    writeFileSync(file, "test frame")
    rendered = true
  }
  await assert.rejects(
    publishFrame(
      output,
      async () => {
        assert.equal(rendered, true)
        throw new Error("Worktree changed")
      },
      render
    ),
    /Worktree changed/
  )
  assert.deepEqual(readdirSync(directory), [])
  await assert.rejects(
    publishFrame(output, () => writeFileSync(output, "first"), render),
    { code: "EEXIST" }
  )
  assert.equal(readFileSync(output, "utf8"), "first")
  rmSync(output)
  await publishFrame(output, () => {}, render)
  assert.deepEqual(readdirSync(directory), ["out.png"])
  assert.equal(readFileSync(output, "utf8"), "test frame")
  if (process.platform !== "win32") assert.equal(statSync(output).mode & 0o777, 0o600)
})

const tab = { id: "session", kind: "chat", folder: "tree:1" }
const navigation = {
  workspaces: [{ home: tab, tabs: [{ id: "file:pane", kind: "file" }] }]
}
const values = { size: "1280x820", scale: "1" }

test("compact frames must explicitly request a single sidebar drawer", async () => {
  const compact = { ...values, size: "719x600" }
  const args = { ...compact, "sidebar-drawer": [true] }
  assert.equal((await frameData(compact, navigation, assert.fail)).sidebar_drawer, undefined)
  assert.equal((await frameData(args, navigation, assert.fail)).sidebar_drawer, true)
  for (const change of [
    { size: "720x600" },
    { "hide-sidebar": true },
    { "sidebar-drawer": [true, true] },
    { models: true },
    { harnesses: [true] },
    { lightbox: [true] },
    { inspector: true }
  ])
    await assert.rejects(
      frameData({ ...args, ...change }, navigation, assert.fail),
      /--sidebar-drawer/
    )
})

test("only an explicit appearance override produces dark comparison frames", async () => {
  const dark = await frameData({ ...values, dark: true }, navigation, assert.fail)
  const light = await frameData(values, navigation, assert.fail)
  assert.equal(dark.dark, true)
  assert.equal(light.dark, false)
  assert.deepEqual(dark, { ...light, dark: true })
})

test("frame drafts require explicit bounded UTF-8 input and an editable destination", async () => {
  const args = { ...values, "draft-stdin": true }
  const data = Buffer.from("1\n  🌱\n3")
  assert.equal((await frameData(values, navigation, assert.fail, [data])).draft, undefined)
  assert.equal(
    (await frameData(args, navigation, assert.fail, [data.subarray(0, 5), data.subarray(5)])).draft,
    data.toString()
  )
  for (const input of [{ isTTY: true }, [Buffer.alloc(65536), data], [Buffer.from([255])]])
    await assert.rejects(frameData(args, navigation, assert.fail, input), /UTF-8|encoded|64 KiB/)
  await assert.rejects(
    frameData({ ...args, tab: "file:pane", worktree: true }, navigation, assert.fail, [data]),
    /composer/
  )
})

test("Harnesses frames request only the verified local reports and reject other surfaces", async () => {
  const args = { ...values, worktree: true, harnesses: [true] }
  const report = { route: "@harnesses", ok: true, harnesses: [] }
  const reads = []
  const frame = await frameData(args, navigation, (name) => {
    reads.push(name)
    return report
  })
  assert.deepEqual(reads, ["@harnesses"])
  assert.equal(frame.harnesses, report)
  for (const change of [
    { tab: "tab" },
    { models: true },
    { preview: true },
    { worktree: false },
    { harnesses: [true, true] }
  ])
    await assert.rejects(frameData({ ...args, ...change }, navigation, assert.fail), /--harnesses/)
  for (const change of [{ route: "@models" }, { ok: false }, { harnesses: null }])
    await assert.rejects(
      frameData(args, navigation, () => ({ ...report, ...change })),
      /unavailable/
    )
})

test("a visible model chooser uses live worktree choices and leaves a fresh draft unselected", async () => {
  const args = { ...values, worktree: true, models: true }
  const catalog = [{ id: "gardener", models: [{ id: "rose" }] }]
  const open = (route) => ({ route, ok: true, catalog })
  const frame = await frameData(args, navigation, open)
  assert.equal(frame.models, true)
  assert.equal(frame.navigation.catalog, catalog)
  assert.equal(frame.model, undefined)
  const selected = await frameData(
    { ...args, harness: "gardener", model: "rose" },
    navigation,
    open
  )
  assert.equal(selected.model, "rose")
  assert.equal(selected.models, true)
  for (const change of [{ tab: "session" }, { worktree: false }, { model: "rose" }])
    await assert.rejects(frameData({ ...args, ...change }, navigation, assert.fail), /together/)
  await assert.rejects(
    frameData(args, navigation, (route) => ({ route, ok: true, catalog: [] })),
    /available/
  )
})

test("explicit New Chat frames use a verified discovery result without silently substituting a model", async () => {
  const catalog = [{ id: "gardener", models: [{ id: "rose" }], efforts: [{ id: "max" }] }]
  const args = { ...values, worktree: true, harness: "gardener", model: "rose", effort: "max" }
  const open = (route) => ({ route, ok: true, catalog })
  const frame = await frameData(args, navigation, open)
  assert.equal(frame.model, args.model)
  assert.equal(frame.effort, args.effort)
  assert.equal(frame.navigation.catalog, catalog)
  assert.equal(navigation.catalog, undefined)
  for (const change of [
    { tab: "chat" },
    { worktree: false },
    { model: "" },
    { harness: undefined }
  ])
    await assert.rejects(frameData({ ...args, ...change }, navigation, assert.fail), /together/)
  for (const change of [{ harness: "other" }, { model: "other" }, { effort: "other" }])
    await assert.rejects(frameData({ ...args, ...change }, navigation, open), /available/)
  await assert.rejects(
    frameData(args, navigation, () => open("@wrong")),
    /discovery/
  )
  await assert.rejects(
    frameData(args, navigation, (route) => ({ ...open(route), catalog: [...catalog, ...catalog] })),
    /available/
  )
})

test("preview is limited to Markdown tabs, with explicit in-folder link selection", async () => {
  const options = { ...values, tab: tab.id, worktree: true, preview: true }
  await assert.rejects(frameData(options, navigation, assert.fail), /Markdown/)
  const md = { id: "file:md", kind: "file", format: "md", folder: "tree:1" }
  const listing = { workspaces: [{ tabs: [md] }] }
  const target = { id: "preview:7", kind: "file", folder: "tree:1" }
  const args = { ...options, tab: md.id, follow: "notes.txt" }
  const opened = []
  const open = (route) => {
    opened.push(route)
    return { route, ok: true, document: "Title", links: [{ href: args.follow, tab: target }] }
  }
  await assert.rejects(frameData({ ...args, preview: false }, listing, assert.fail), /preview/)
  const frame = await frameData(args, listing, open)
  assert.equal(frame.preview, true)
  assert.equal(frame.file.route, target.id)
  assert.deepEqual(opened, [md.id, target.id])
  target.folder = "tree:2"
  await assert.rejects(frameData(args, listing, open))
  assert.deepEqual(opened, [md.id, target.id, md.id])
})

test("read a fixed distance above the latest chat message", async () => {
  const opts = { ...values, worktree: true, tab: tab.id, "above-bottom": "140" }
  const frame = await frameData(opts, navigation, (route) => ({ route, ok: true }))
  assert.equal(frame.above_bottom, 140)
  for (const invalid of [
    { tab: undefined },
    { tab: "file:pane" },
    { follow: "Sample.md" },
    { "above-bottom": "4097" },
    { "above-bottom": "8e2" }
  ]) {
    await assert.rejects(
      frameData({ ...opts, ...invalid }, navigation, assert.fail),
      /chat tab|above-bottom/
    )
  }
})

test("New Chat renders at a chosen scale without querying a machine", async () => {
  const frame = await frameData({ ...values, scale: "2" }, navigation, assert.fail)
  assert.deepEqual(frame, {
    navigation,
    dark: false,
    width: 1280,
    height: 820,
    scale: 2,
    sidebar: true
  })
})

test("the inspector follows the active chat in the frame", async () => {
  const routes = []
  const opts = { ...values, worktree: true, tab: tab.id, inspector: true, "hide-sidebar": true }
  const frame = await frameData(opts, navigation, (route) => {
    routes.push(route)
    return { route, ok: true }
  })
  assert.deepEqual(routes, ["session", "tree:1"])
  assert.equal(frame.page.route, "session")
  assert.equal(frame.folder.route, "tree:1")
  assert.equal(frame.sidebar, false)
})

test("following an explicit worktree link resolves only its scoped document", async () => {
  const opts = { ...values, worktree: true, tab: tab.id, follow: "Readme.md#L3" }
  const routes = []
  const target = { id: "file:doc", kind: "file", folder: tab.folder }
  const open = (route) => {
    routes.push(route)
    return route === tab.id
      ? { route, ok: true, links: [{ href: opts.follow, tab: target }] }
      : { route, ok: true, document: "Example" }
  }
  const frame = await frameData(opts, navigation, open)
  assert.equal(frame.file.route, target.id)
  assert.deepEqual(routes, [tab.id, target.id])
  routes.length = 0
  await assert.rejects(frameData({ ...opts, follow: "https://example.invalid/" }, navigation, open))
  target.folder = "tree:other"
  await assert.rejects(frameData(opts, navigation, open))
  assert.deepEqual(routes, [tab.id, tab.id])
})

test("unknown and ambiguous tabs cannot cause a document read", async () => {
  const opts = { ...values, worktree: true, tab: "other" }
  await assert.rejects(frameData(opts, navigation, assert.fail), /active chat or file/)
  const duplicate = { workspaces: [{ home: tab, tabs: [tab] }] }
  opts.tab = tab.id
  await assert.rejects(frameData(opts, duplicate, assert.fail), /active chat or file/)
})

test("a stale page cannot silently replace the requested tab", async () => {
  const opts = { ...values, worktree: true, tab: "file:pane" }
  await assert.rejects(
    frameData(opts, navigation, () => ({ route: tab.id, ok: true })),
    /tab is unavailable/
  )
})

test("a frame opens activity only when the chosen reply offers it", async () => {
  const opts = { ...values, worktree: true, tab: tab.id, worked: "turn" }
  const key = "work:session:turn:2"
  const routes = []
  const open = (route) => {
    routes.push(route)
    return route === tab.id
      ? { route, ok: true, lines: [{ user: false, detail: key }] }
      : { route, ok: true, steps: [] }
  }
  const frame = await frameData(opts, navigation, open)
  assert.equal(frame.activity.route, key)
  assert.deepEqual(routes, [tab.id, key])
  routes.length = 0
  await assert.rejects(frameData({ ...opts, worked: "another" }, navigation, open))
  assert.deepEqual(routes, [tab.id])
  await assert.rejects(frameData({ ...opts, follow: "guide.md" }, navigation, assert.fail))
  await assert.rejects(frameData({ ...values, tools: true }, navigation, assert.fail))
  await assert.rejects(frameData({ ...opts, tools: true }, navigation, open), /no grouped tools/)
  const expanded = await frameData({ ...opts, tools: true }, navigation, (route) => ({
    ...open(route),
    steps: [{ labels: [{ text: "Read the example skill" }] }]
  }))
  assert.equal(expanded.tools, true)
})

test("invalid dimensions and incomplete inspector options fail before reading", async () => {
  for (const size of ["419x820", "1280x300", "1280x820x2", "1024x1.5", "2561x1600"]) {
    await assert.rejects(frameData({ ...values, size }, navigation, assert.fail))
  }
  for (const flags of [{ scale: "3" }, { inspector: true }, { tab: tab.id }]) {
    await assert.rejects(frameData({ ...values, ...flags }, navigation, assert.fail))
  }
})

test("read-only opening frames cannot carry a send ticket or conflict with the picker", async () => {
  const args = {
    ...values,
    worktree: true,
    harness: "garden",
    model: "rose",
    opening: [true],
    "draft-stdin": true
  }
  const data = [Buffer.from("First\n  line")]
  const catalog = [{ id: "garden", models: [{ id: "rose" }] }]
  const frame = await frameData(args, navigation, (route) => ({ route, ok: true, catalog }), data)
  assert.equal(frame.opening, true)
  assert.equal(frame.draft, "First\n  line")
  for (const change of [{ models: true }, { opening: [true, true] }, { "draft-stdin": false }])
    await assert.rejects(
      frameData({ ...args, ...change }, navigation, assert.fail, data),
      /opening/
    )
  await assert.rejects(
    frameData(args, { ...navigation, launch: "live" }, assert.fail, data),
    /opening/
  )
  await assert.rejects(
    frameData(args, navigation, assert.fail, [Buffer.alloc(8193, 97)]),
    /opening/
  )
})

test("frame attachments include only bounded display data, with separate limits on navigation", async () => {
  const path = fileURLToPath(new URL("../www/public/codevisor-icon.png", import.meta.url))
  const args = { ...values, worktree: true, attachment: [path, path, path] }
  const settings = await frameData(args, navigation, assert.fail)
  assert.equal(settings.assets.length, 3)
  assert.equal(new Set(settings.assets.map((a) => a.id)).size, 3)
  for (const asset of settings.assets) {
    assert.equal(asset.name, "codevisor-icon.png")
    assert.ok(asset.width > 0 && asset.width <= 320 && asset.height > 0 && asset.height <= 280)
    assert.equal(Buffer.from(asset.rgba, "base64").length, asset.width * asset.height * 4)
  }
  const packet = launchPacket(settings, "metal")
  assert.ok(Buffer.byteLength(packet) > 2 ** 20)
  assert.equal(packet.includes(path), false)
  assert.equal(JSON.parse(packet).metal, "metal")
  assert.throws(() => launchPacket({ ...settings, navigation: "a".repeat(2 ** 20) }, ""), /large/)
  assert.throws(
    () => launchPacket({ assets: [{ width: 1, height: 1, rgba: "a".repeat(500) }] }, ""),
    /thumbnail/
  )
  for (const change of [
    { worktree: false },
    { attachment: [] },
    { attachment: Array(11).fill(path) },
    { preview: true }
  ])
    await assert.rejects(frameData({ ...args, ...change }, navigation, assert.fail), /attachment/)
})

test("lightbox frames decode the selected staged image without exposing its path in the launch packet", async () => {
  const icon = fileURLToPath(new URL("../www/public/screenshots/og.png", import.meta.url))
  const text = fileURLToPath(new URL("./README.md", import.meta.url))
  const args = { ...values, worktree: true, lightbox: [true], attachment: [text, icon] }
  const { image, ...frame } = await frameData(args, navigation, assert.fail)
  assert.equal(frame.lightbox, frame.assets[1].id)
  assert.ok(image.width > frame.assets[1].width)
  assert.equal(image.pixels.length, image.width * image.height * 4)
  const input = launchPacket(frame, "")
  assert.ok(!input.includes(icon) && !input.includes("pixels"))
  for (const change of [
    { attachment: [text] },
    { attachment: undefined },
    { models: true },
    { lightbox: [true, true] },
    { harnesses: [true] }
  ])
    await assert.rejects(frameData({ ...args, ...change }, navigation, assert.fail), /lightbox/)
})

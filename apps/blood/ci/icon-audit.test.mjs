import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { auditIcons } from "./icon-audit.mjs"

const artwork = `fn mark_catalog() -> Vec<MarkGroup> {
    [MarkGroup { title: "Sample", names: ["folder", "git-open"] }]
}
fn mark_path(name: str) -> str {
    match name {
        "folder" => "R 2 4 20 16 3"
        "git-open" => "M 4 4 L 20 20"
        _ => ""
    }
}`

function audit(t, sources) {
  const root = mkdtempSync(join(tmpdir(), "blood icon audit "))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  for (const [name, text] of Object.entries({ "mark_art.blood": artwork, ...sources })) {
    const file = join(root, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  return auditIcons(root)
}

test("Blood client and native host sources use app-owned marks", () => {
  assert.deepEqual(auditIcons(), [])
})

test("app marks, explicit file and emoji icons, and provider artwork remain available", (t) => {
  const issues = audit(t, {
    "views/menu.blood": `fn menu(mut v: ui.View<Msg>) {
      let button = IconButton { title: "Open", glyph: "folder" }
      icon_button(mut v, "add", button, .Open)
      v.icon("file", path, size, ui.IconSpec { kind: ui.IconKind.File })
      v.icon_styled("face", name, size, ui.IconSpec { kind: .Emoji }, style)
      let file = ui.IconSpec { kind: .File }
      v.icon("named", path, size, file)
      v.image("provider", size, logo)
      v.text("shortcut", "↑", style)
      ui.kit.spinner(mut v, "busy", 12.0, ink)
      symbol(mut v, "machine", s.navigation.symbol, 12.0, 18.0, tint)
    }`,
    "host.m": "[NSWorkspace.sharedWorkspace iconForContentType:UTTypeFolder]",
    "machine.swift": "struct Machine { let systemName: String }",
    "artwork.mjs": 'const folder = join(repo, "packages/swift/CodevisorUI/Symbols")',
    "machine.mjs": 'const machine = { systemName: "macOS", kind: hasArt ? "symbol" : "image" }'
  })

  assert.deepEqual(issues, [])
})

test("tests and quoted or commented examples do not mask production calls in nested files", (t) => {
  const forbidden = 'v.system_symbol("key", "folder", size, pt, weight, tint)'
  const issues = audit(t, {
    "nested/window_tests.blood": forbidden,
    "nested/fixtures/menu.blood": forbidden,
    "nested/fixtures.mjs": 'import "sf-symbols"',
    "nested/example.test.mjs": 'import "sf-symbols"',
    "test/menu.m": "[NSImage imageWithSystemSymbolName:name accessibilityDescription:nil]",
    "nested/tests/sample.swift": 'Image(systemName: "folder")',
    "nested/panel.blood": [
      'test "sample" { if ready { ' + forbidden + " } }",
      "/* " + forbidden + " */",
      'let example = "https://example.invalid/v.system_symbol()"',
      "// " + forbidden,
      "v .",
      "  system_symbol_styled",
      '  ("view", "folder", size, pt, weight, tint, style)'
    ].join("\r\n")
  })

  assert.deepEqual(issues, [
    "nested/panel.blood:6: System symbol API system_symbol_styled, use codevisor_mark"
  ])
})

test("default and low-level SDK drawing routes cannot bypass the renderer", (t) => {
  const cases = [
    ["let render = ui.View.system_symbol", "system_symbol"],
    ["let raw = ui.IconSpec { weight: 2 }", "IconSpec"],
    ["let kind = ui.IconKind.Symbol", "Symbol"],
    ["let kind: ui.IconKind = .Symbol", "Symbol"],
    ['v.icon("key", name, size, spec)', "icon"],
    ['v.icon_styled("key", name, size, spec, style)', "icon_styled"],
    ["ui.engine.icon_symbol(bounds, clip, bytes)", "icon_symbol"],
    ["ui.engine.icon_run(bounds, clip, bytes, 0)", "icon_run"],
    ["ui.engine.ICON_SYMBOL", "ICON_SYMBOL"],
    ["v.decl.icons.push(icon)", "push"],
    ["ui.kit.icon_button<Msg>(mut v, key, title, name)", "icon_button"],
    ["ui.kit.checkbox(mut v, key, title, .On)", "checkbox"],
    ["ui.kit.accordion(mut v, key, body)", "accordion"],
    ["ui.kit.select(mut v, key, choices)", "select"]
  ]
  const source = cases.map(([line]) => line).join("\n")
  const issues = audit(t, { "draw.blood": source })

  const expected = cases.map(
    ([, name], index) =>
      "draw.blood:" + (index + 1) + ": System symbol API " + name + ", use codevisor_mark"
  )
  assert.deepEqual(issues, expected)
})

test("native selectors, Swift image labels, and imported symbol assets are reported at source", (t) => {
  const issues = audit(t, {
    "host/menu.h": "#import <Symbols/Symbols.h>",
    "host/menu.mm": '[NSImage imageWithSystemSymbolName:@"folder" accessibilityDescription:nil]',
    "host/sidebar.m": String.raw`NSSelectorFromString(@"imageWithSys" @"temSym\u0062olName:accessibilityDescription:")`,
    "host/title.swift": 'Image(systemName: "folder")',
    "host/tool.swift": 'Label("Open", systemImage: "folder")',
    "host/window.c": "draw(UI_ICON_SYMBOL, name)",
    "loader.mjs": String.raw`import icons from "sf-\x73ymbols"`,
    "manifest.blood": 'let source = "Tools.symbolset/Contents.json"'
  })

  assert.deepEqual(issues, [
    "host/menu.h:1: System symbol API Symbols, use codevisor_mark",
    "host/menu.mm:1: System symbol API imageWithSystemSymbolName, use codevisor_mark",
    "host/sidebar.m:1: System symbol reference SystemSymbolName",
    "host/title.swift:1: System symbol API systemName, use codevisor_mark",
    "host/tool.swift:1: System symbol API systemImage, use codevisor_mark",
    "host/window.c:1: System symbol API UI_ICON_SYMBOL, use codevisor_mark",
    "loader.mjs:1: System symbol reference sf-symbols",
    "manifest.blood:1: System symbol reference .symbolset"
  ])
})

test("escaped scalars, UTF-8 bytes and icon fonts cannot hide system glyphs", (t) => {
  const issues = audit(t, {
    "a.blood": String.raw`let name = "\u{f0042}"`,
    "b.m": String.raw`NSString *name = @"\U000F0123";`,
    "c.cpp": String.raw`const char *name = "\xee\x80\x81";`,
    "d.mjs": String.raw`const name = "\uE922"`,
    "e.swift": 'let name = "' + String.fromCodePoint(0x100012) + '"',
    "f.mjs": "String.fromCodePoint(0xe921)",
    "g.c": 'CreateFontW(L"Segoe Fluent Icons")'
  })

  const glyphs = ["a.blood", "b.m", "c.cpp", "d.mjs", "e.swift", "f.mjs"]
  assert.deepEqual(issues, [
    ...glyphs.map((file) => file + ":1: Private-use glyph, draw an app-owned mark instead"),
    "g.c:1: System symbol reference Segoe Fluent Icons"
  ])
})

test("a gallery entry and its nonempty drawable path must agree", (t) => {
  const issues = audit(t, {
    "mark_art.blood": `fn mark_catalog() -> Vec<MarkGroup> {
      [MarkGroup { names: ["first", "second", "second", "empty", "bad", "still"] }]
    }
    fn mark_path(name: str) -> str {
      match name {
        "second" => "D 4 4 2"
        "second" => "D 3 3 1"
        "empty" => ""
        "bad" => "M 0 1 L 25 10"
        "orphan" => "M 3 3 L 9 9"
        "still" => "M 4 4 L 4.0 4 Z"
        _ => ""
      }
    }`
  })

  assert.deepEqual(issues, [
    "mark_art.blood:2: Duplicate catalog entry for second",
    "mark_art.blood:2: Missing mark_path drawing for first",
    "mark_art.blood:7: Duplicate mark path for second",
    'mark_art.blood:8: Invalid or empty mark path for "empty"',
    'mark_art.blood:9: Invalid or empty mark path for "bad"',
    "mark_art.blood:10: Missing mark_catalog entry for orphan",
    'mark_art.blood:11: Invalid or empty mark path for "still"'
  ])
})

test("missing artwork reports the catalog problem once instead of blaming every caller", (t) => {
  const issues = audit(t, {
    "mark_art.blood": 'let example = "folder"',
    "view.blood": 'symbol(mut v, "menu", "folder", pt, side, tint)'
  })
  assert.deepEqual(issues, ["mark_art.blood:1: Expected mark_catalog names and mark_path drawings"])
})

test("unknown server names need an explicit empty path to trigger the app fallback", (t) => {
  const missing = artwork.replace('_ => ""', "")
  const painted = artwork.replace('_ => ""', '_ => "D 4 4 2"')

  assert.deepEqual(audit(t, { "mark_art.blood": missing }), [
    'mark_art.blood:5: Missing mark_path fallback _ => ""'
  ])
  assert.deepEqual(audit(t, { "mark_art.blood": painted }), [
    "mark_art.blood:8: Unknown marks must return an empty path"
  ])
})

test("renderer arguments are distinct from keys, labels and unrelated match inputs", (t) => {
  const issues = audit(t, {
    "view.blood": String.raw`fn show(mut v: ui.View<Msg>) {
      symbol(mut v, key("pane", row.id), "no.one", size, edge, ink)
      weighted_symbol(mut v, "key", if active { "folder" } else { "no.two" }, size, edge, 1, ink)
      codevisor_mark(mut v, "name", "no.three", bounds, style)
      mark_in(mut v, "icon", "no.\u{66}our", pt, size, weight, color)
      let path = mark_path("no.five")
      let button = IconButton { title: "Open", glyph: "no.six" }
      let row = NativeSidebarRow { symbol: "no.seven", title: "Example" }
      let other = match mode { "text.only" => "not.an.icon" }
    }`
  })

  assert.deepEqual(issues, [
    'view.blood:2: Missing app-owned mark "no.one"',
    'view.blood:3: Missing app-owned mark "no.two"',
    'view.blood:4: Missing app-owned mark "no.three"',
    'view.blood:5: Missing app-owned mark "no.four"',
    'view.blood:6: Missing app-owned mark "no.five"',
    'view.blood:7: Missing app-owned mark "no.six"',
    'view.blood:8: Missing app-owned mark "no.seven"'
  ])
})

test("forwarded mark names reach constants, branch results, tuple slots and indexed lists", (t) => {
  const issues = audit(t, {
    "controls.blood": `fn row(title: str, mut v: ui.View<Msg>, art: str) {
      symbol(mut v, title, art, size, edge, tint)
    }
    const DEFAULT_GLYPH: str = "no.constant"`,
    "options.blood": `fn choose(kind: str) -> str {
      match kind {
        "not.an.icon" => if special { "no.nested" } else { "folder" }
        _ => DEFAULT_GLYPH
      }
    }
    fn render(mut v: ui.View<Msg>) {
      let picture = choose(mode)
      row("label", mut v, picture.clone())
      let (title, keys, glyph) = match placement {
        .New => ("New tab", "⌘T", "no.tuple")
        _ => ("Other", "⌥1", "folder")
      }
      let item = CommandChoice { title, keys, glyph }
      let icons = ["folder", "no.array"]
      row(title, mut v, icons[i])
      for glyph in ["no.loop", "folder"] { row(title, mut v, glyph) }
    }`
  })

  assert.deepEqual(issues, [
    'controls.blood:4: Missing app-owned mark "no.constant"',
    'options.blood:3: Missing app-owned mark "no.nested"',
    'options.blood:11: Missing app-owned mark "no.tuple"',
    'options.blood:15: Missing app-owned mark "no.array"',
    'options.blood:17: Missing app-owned mark "no.loop"'
  ])
})

test("only pushes to the rendered vector supply marks, including lists built in a helper", (t) => {
  const issues = audit(t, {
    "gallery.blood": `fn choices() -> Vec<str> {
      let labels = Vec.new<str>()
      let icons = Vec.new<str>()
      labels.push("Open")
      icons.push("no.helper")
      move icons
    }
    fn gallery(mut v: ui.View<Msg>) {
      for art in choices() { symbol(mut v, "choice", art, pt, side, tint) }
      let icons = Vec.with_capacity<str>(2)
      icons.push("folder")
      icons.push("no.local")
      symbol(mut v, "selected", icons[i], pt, side, tint)
    }`
  })

  assert.deepEqual(issues, [
    'gallery.blood:5: Missing app-owned mark "no.helper"',
    'gallery.blood:12: Missing app-owned mark "no.local"'
  ])
})

test("nested menu bindings cannot hide an outer mark or turn a text label into one", (t) => {
  const issues = audit(t, {
    "menu.blood": `fn menu(mut v: ui.View<Msg>, expanded: bool) {
      let art = "no.outer"
      if expanded {
        let art = "folder"
        symbol(mut v, "child", art, pt, side, tint)
      }
      for art in ["folder"] { symbol(mut v, "choice", art, pt, side, tint) }
      symbol(mut v, "parent", art, pt, side, tint)
      let glyph = "⌘T"
      label(mut v, "shortcut", glyph, 12, regular, color)
    }`
  })

  assert.deepEqual(issues, ['menu.blood:2: Missing app-owned mark "no.outer"'])
})

test("only sidebar destination choices can omit a glyph", (t) => {
  const issues = audit(t, {
    "menu.blood": `fn section() -> Vec<SidebarOption> {
      [
        SidebarOption { key: "list", title: "No Section", operation: .Assign }
        SidebarOption { key: "move", title: "Move to Section", operation: .Submenu }
        SidebarOption { key: "create", glyph: "folder", operation: .NewSection }
      ]
    }`
  })
  assert.deepEqual(issues, ["menu.blood:4: Sidebar action needs a glyph"])
})

test("shapes outside the native canvas and degenerate fills cannot stand in for icons", (t) => {
  for (const path of ["B 24 24 4 4", "B 2 4 0 6", "R 12 10 14 6 2", "D 1 5 2", "T 1 1 2 2 3 3"]) {
    const issues = audit(t, {
      "mark_art.blood": artwork.replace("R 2 4 20 16 3", path)
    })
    assert.deepEqual(issues, ['mark_art.blood:6: Invalid or empty mark path for "folder"'], path)
  }
})

test("sidebar rows allow a blank default but flag an empty named action and a missing native mark", (t) => {
  const issues = audit(t, {
    "menu.blood": `struct SidebarOption { glyph: str = "" }
    fn row_option(op: SidebarOperation) -> SidebarOption {
      let (key, title, glyph) = match op {
        .Pin => ("pin", "Pin", "")
        _ => ("", "", "")
      }
      SidebarOption { key, title, glyph, operation: op }
    }
    fn native(item: SidebarOption) -> NativeSidebarRow {
      let symbol = if item.checked { "no.checked" } else { item.glyph.clone() }
      NativeSidebarRow { title: item.title.clone(), symbol: move symbol }
    }`
  })

  assert.deepEqual(issues, [
    "menu.blood:4: Empty mark name, supply a mark_catalog entry",
    'menu.blood:10: Missing app-owned mark "no.checked"'
  ])
})

test("Git interpolation checks the prefixed result of each method return", (t) => {
  const issues = audit(t, {
    "pull.blood": `fn SidebarPullRequest.symbol(pr: SidebarPullRequest) -> str {
      if pr.state == "merged" { return "merge" }
      if pr.draft { return "draft" }
      "open"
    }
    fn badge(pr: SidebarPullRequest, mut v: ui.View<Msg>) {
      let name = pr.symbol()
      symbol(mut v, "key", "git-\${name}", 12.0, 16.0, tint)
    }`
  })

  assert.deepEqual(issues, [
    'pull.blood:2: Missing app-owned mark "git-merge"',
    'pull.blood:3: Missing app-owned mark "git-draft"'
  ])
})

test("bot allowlists, machine fallbacks and translated activity keys reach app marks", (t) => {
  const issues = audit(t, {
    "bot-roster.mjs": `const symbols = new Set(["folder", "no.bot"])
const symbol = symbols.has(bot.symbolName) ? bot.symbolName : "no.default"
const title = ready ? "Available" : "Busy"
const subtitle = compact ? bot.symbolName : "No symbol"`,
    "workspaces.mjs": `const row = {
  symbol: typeof info.icon === "string" && /^[a-z0-9.]{1,48}$/.test(info.icon)
    ? info.icon
    : "no.machine"
}`,
    "activity-groups.mjs": `const builtinIcons = new Map([["computer", "display"], ["other", "unmapped"]])
function executionIcon(ref) { return ref.id ? "service" : undefined }`,
    "activity.blood": `fn marker(icon: str) -> str {
      match icon {
        "display" => "folder"
        "service" => "no.service"
        _ => "folder"
      }
    }
    fn draw(mut v: ui.View<Msg>) {
      symbol(mut v, "key", marker(step.icon), size, side, tint)
    }`
  })

  assert.deepEqual(issues, [
    "activity-groups.mjs:1: Missing activity marker mapping for unmapped",
    'activity.blood:4: Missing app-owned mark "no.service"',
    'bot-roster.mjs:1: Missing app-owned mark "no.bot"',
    'bot-roster.mjs:2: Missing app-owned mark "no.default"',
    'workspaces.mjs:4: Missing app-owned mark "no.machine"'
  ])
})

test("activity return values require translations while bot fallbacks reference drawings directly", (t) => {
  const issues = audit(t, {
    "activity-groups.mjs": `function executionIcon(ref) {
  if (ref.kind === "app") return "display"
  return ref.id ? "browser" : "fallback"
}`,
    "activity.blood":
      'fn marker(icon: str) -> str { match icon { "browser" => "folder" _ => "folder" } }',
    "bot-create.mjs": 'const body = { "symbolName": bot.symbolName ?? "missing" }'
  })

  assert.deepEqual(issues, [
    "activity-groups.mjs:2: Missing activity marker mapping for display",
    "activity-groups.mjs:3: Missing activity marker mapping for fallback",
    'bot-create.mjs:1: Missing app-owned mark "missing"'
  ])
})

test("unknown producers fail at the dynamic site instead of silently using fallback art", (t) => {
  const issues = audit(t, {
    "panel.blood": 'symbol(mut v, "key", platform_name(mode), pt, edge, tint)'
  })
  assert.deepEqual(issues, ["panel.blood:1: Unresolved mark producer platform_name"])
})

test("icon slots reject literal and escaped text glyphs", (t) => {
  const issues = audit(t, {
    "caption.blood": String.raw`v.text("icon", "\u{2699}", style)
label(mut v, "symbol", "★", 12, regular, color)
v.text_box("mark", "←", .Fill, .Hug, style)
v.button_box("glyph", "⚙️", .Fill, .Fill, style, msg)
v.text_box("mark", block.label, .Fill, .Hug, style)`
  })

  assert.deepEqual(issues, [
    "caption.blood:1: Text glyph in an icon slot, use codevisor_mark",
    "caption.blood:2: Text glyph in an icon slot, use codevisor_mark",
    "caption.blood:3: Text glyph in an icon slot, use codevisor_mark",
    "caption.blood:4: Text glyph in an icon slot, use codevisor_mark"
  ])
})

test("typed defaults and early returns are checked without treating status inputs as icons", (t) => {
  const issues = audit(t, {
    "status.blood": `struct LabMarks { selected: str = "no.selection" }
    struct BotRow { symbol: str = "no.avatar" }
    fn select(mut marks: LabMarks) { marks.selected = "no.lab" }
    fn status_symbol(status: str) -> str {
      if status == "ready" { return "folder" }
      if status == "failed" { return "no.failure" }
      if status == "waiting" { return "" }
      ""
    }
    fn display(mut v: ui.View<Msg>, status: str) {
      let choice = status_symbol(status)
      if !choice.is_empty() { symbol(mut v, "state", choice, pt, size, color) }
    }`
  })

  assert.deepEqual(issues, [
    'status.blood:1: Missing app-owned mark "no.selection"',
    'status.blood:2: Missing app-owned mark "no.avatar"',
    'status.blood:3: Missing app-owned mark "no.lab"',
    'status.blood:6: Missing app-owned mark "no.failure"',
    "status.blood:7: Empty mark name, supply a mark_catalog entry"
  ])
})

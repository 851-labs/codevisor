import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { checkSystemSymbols, groups, parts, tokenize } from "./icon-tokens.mjs"

const client = fileURLToPath(new URL("../", import.meta.url))
const renderer = /^(symbol|weighted_symbol|mark_in|codevisor_mark|mark_path)$/
const interpolation = /^(.*?)\$\{(\w+)\}$/

export function auditIcons(root = client) {
  const issues = new Set()
  const report = (token, message) => issues.add(token.at + ": " + message)
  const app = {
    report,
    catalog: new Map(),
    paths: new Map(),
    aliases: new Set(),
    references: [],
    functions: new Map(),
    callers: new Map(),
    constants: new Map()
  }

  for (const file of sources(root)) {
    const source = readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n")
    const tokens = tokenize(file, source)
    if (/\.blood$/i.test(file)) indexBlood(app, tokens)
    if (/\.[cm]?[jt]sx?$/i.test(file))
      indexBridge(app, tokens, /(^|\/)activity-groups\.mjs$/.test(file))
    for (const group of groups(tokens)) checkSystemSymbols(group, file, report)
  }

  checkArtwork(app)
  if (app.paths.size) {
    for (const reference of app.references) checkReference(app, reference)
  }
  return [...issues].toSorted(byLocation)
}

function byLocation(left, right) {
  const [a, line] = left.split(":")
  const [b, other] = right.split(":")
  if (a !== b) return a < b ? -1 : 1
  return Number(line) - Number(other)
}

function* sources(root, prefix = "") {
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const file = prefix + entry.name
    if (/^(?:tests?|__tests__|fixtures?|node_modules|\.git)$/i.test(entry.name)) continue
    if (entry.isDirectory()) yield* sources(root, file + "/")
    if (!entry.isFile() || file === "ci/icon-audit.mjs" || file === "ci/icon-tokens.mjs") continue
    if (/(?:^|[._-])(?:tests?|spec|fixtures?)\.[^.]+$/i.test(entry.name)) continue
    if (
      /\.(?:blood|[cm]?[jt]sx?|swift|mm?|c|cc|cpp|cxx|h|hh|hpp|hxx|inc|metal|svg|css|html)$/i.test(
        file
      )
    )
      yield file
  }
}

function checkArtwork(app) {
  const catalog = app.functions.get("mark_catalog")?.body ?? []
  for (const group of groups(catalog)) {
    for (const [i, token] of group.entries()) {
      if (token.text !== "names" || group[i + 2]?.text !== "[") continue
      for (const name of group[i + 2].body)
        if (name.text !== ",") register(app, app.catalog, name, "catalog entry")
    }
  }

  const lookup = app.functions.get("mark_path")?.body ?? []
  const match = lookup.find((token) => token.text === "{")
  const arms = match?.body ?? []
  let fallback
  for (const [i, token] of arms.entries()) {
    if (!i || token.text !== "=>") continue
    const key = arms[i - 1]
    const path = arms[i + 1]?.value
    if (key.text === "_") {
      if (fallback) app.report(key, "Duplicate mark_path fallback")
      if (path !== "") app.report(key, "Unknown marks must return an empty path")
      fallback = key
      continue
    }
    if (!drawable(path)) app.report(key, "Invalid or empty mark path for " + key.text)
    register(app, app.paths, key, "mark path")
  }

  if (!app.catalog.size || !app.paths.size) {
    app.report({ at: "mark_art.blood:1" }, "Expected mark_catalog names and mark_path drawings")
    return
  }
  if (!fallback) app.report(match, 'Missing mark_path fallback _ => ""')
  for (const [name, token] of app.catalog)
    if (!app.paths.has(name)) app.report(token, "Missing mark_path drawing for " + name)
  for (const [name, token] of app.paths)
    if (!app.catalog.has(name)) app.report(token, "Missing mark_catalog entry for " + name)
}

function register(app, map, token, kind) {
  if (!token.value) {
    app.report(token, "Expected a literal " + kind)
    return
  }
  if (map.has(token.value)) app.report(token, "Duplicate " + kind + " for " + token.value)
  map.set(token.value, token)
}

const operands = { M: 2, L: 2, Q: 4, Z: 0, O: 3, D: 3, R: 5, B: 4, T: 6, W: 1, A: 0, P: 0 }

function drawable(path) {
  if (!path || path.length > 1024) return false
  const words = path.split(" ")
  let start
  let ink = false
  for (let i = 0; i < words.length;) {
    const op = words[i++]
    if (!Object.hasOwn(operands, op)) return false
    if (!start && "LQZ".includes(op)) return false
    if (op === "M") start = words.slice(i, i + 2).map(Number)
    if (op === "L" && start.some((value, n) => value !== Number(words[i + n]))) ink = true
    if ("QODRBT".includes(op)) ink = true
    if (!fitsCanvas(op, words.slice(i, i + operands[op]).map(Number))) return false
    if (op === "W" && (Number(words[i]) < 1 || Number(words[i]) > 5)) return false
    for (let n = 0; n < operands[op]; n++) {
      const coordinate = words[i++]
      if (!/^\d{1,2}(?:\.\d)?$/.test(coordinate) || Number(coordinate) > 24) return false
    }
  }
  return ink
}

function fitsCanvas(op, [x, y, a, b, c, d]) {
  if (op === "R" || op === "B") return a > 0 && b > 0 && x + a <= 24 && y + b <= 24
  if (op === "O" || op === "D") return a > 0 && a <= Math.min(x, y, 24 - x, 24 - y)
  if (op === "T")
    return (a * 10 - x * 10) * (d * 10 - y * 10) !== (b * 10 - y * 10) * (c * 10 - x * 10)
  return true
}

function indexBlood(app, tokens) {
  for (const [i, token] of tokens.entries()) {
    if (token.text !== "fn") continue
    const paren = tokens[i + 2]?.text === "." ? i + 4 : i + 2
    if (tokens[paren]?.text !== "(") continue
    const name = tokens
      .slice(i + 1, paren)
      .map((t) => t.text)
      .join("")
    const block = tokens.find(
      (t, j) => j > paren && t.text === "{" && !["needs", "from"].includes(tokens[j - 1].text)
    )
    if (!block) continue

    const params = new Map()
    for (const [position, param] of parts(tokens[paren].body).entries()) {
      const colon = param.findIndex((t) => t.text === ":")
      if (colon > 0) params.set(param[colon - 1].text, { position, type: param[colon + 1]?.text })
    }
    block.scope = { name, params, body: block.body }
    app.functions.set(name, block.scope)
  }
  indexGroup(app, tokens, {})
}

function indexGroup(app, tokens, scope, owner, parent) {
  if (
    owner === "SidebarOption" &&
    scope.name &&
    scope.body !== tokens &&
    !tokens.some((t) => t.text === "glyph")
  ) {
    const assignment = tokens.some(
      (t, i) =>
        t.text === "operation" &&
        tokens[i + 1]?.text === ":" &&
        tokens[i + 2]?.text === "." &&
        tokens[i + 3]?.text === "Assign"
    )
    if (!assignment && tokens.length) app.report(tokens[0], "Sidebar action needs a glyph")
  }
  const locals = new Map(parent)
  const choice = owner === "Mark" || owner === "Glyph"
  for (const [i, token] of tokens.entries()) {
    const key = token.text
    const next = tokens[i + 1]
    const variable = token.value?.match(interpolation)?.[2] ?? key
    if (locals.has(variable)) token.binding = locals.get(variable)
    const previous = tokens[i - 1]?.text
    if (token.body)
      indexGroup(app, token.body, token.scope ?? scope, previous, token.locals ?? locals)
    if (["Mark", "Glyph"].includes(key) && tokens[i + 2]?.text === "=>") locals.set("name", null)
    if (
      scope.name === "marker" &&
      owner === "icon" &&
      token.value &&
      ["=>", "|"].includes(next?.text)
    )
      app.aliases.add(token.value)

    const field = key === "glyph" || key === "symbol" || (choice && key === "name")
    const shorthand =
      field && /^[A-Z]/.test(owner) && (!i || previous === ",") && (!next || next.text === ",")
    if (shorthand) app.references.push({ scope, expr: [token] })
    if (!next || previous === "let" || previous === "const") continue
    if (["let", "const", "for"].includes(key))
      bind(scope.name ? locals : app.constants, scope, tokens, i)
    if (next.text === "(" && /^\w+$/.test(key) && previous !== "fn")
      indexCall(app, scope, key, next.body, previous === "." ? tokens[i - 2] : undefined)

    const selection =
      key === "selected" && (owner === "LabMarks" || tokens[i - 2]?.text === "marks")
    if ((!field && !selection) || ![":", "="].includes(next.text)) continue
    const typed = tokens[i + 2]?.text === "str"
    if (typed && tokens[i + 3]?.text !== "=") continue
    const expr = tokens.slice(i + (typed ? 4 : 2))
    if (typed && expr[0]?.value === "" && owner === "SidebarOption") continue
    app.references.push({ scope, expr })
  }
}

function bind(vars, scope, tokens, i) {
  const key = tokens[i + 1]
  const equal = tokens[i + 2]?.text === ":" ? i + 4 : i + 2
  if (!["=", "in"].includes(tokens[equal]?.text)) return

  const expr = tokens.slice(equal + 1)
  if (tokens[i].text === "for") {
    const block = expr.find((t) => t.text === "{")
    if (!block) return
    block.locals = new Map(vars)
    vars = block.locals
  }
  if (key.text !== "(") {
    vars.set(key.text, { scope, expr })
    return
  }
  for (const [slot, name] of parts(key.body).entries()) {
    if (name[0]) vars.set(name[0].text, { scope, expr, slot })
  }
}

function indexCall(app, scope, name, tokens, receiver) {
  if (name === "push" && receiver?.binding) {
    receiver.binding.items ??= []
    receiver.binding.items.push(tokens)
    return
  }
  if (!app.callers.has(name)) app.callers.set(name, [])
  app.callers.get(name).push({ scope, tokens, method: Boolean(receiver) })

  if (!renderer.test(name)) return
  const expr = parts(tokens)[name === "mark_path" ? 0 : 2]
  if (expr?.length && expr[1]?.text !== ":") app.references.push({ scope, expr })
}

function checkReference(app, ref) {
  const { expr, scope, slot, prefix = "" } = ref
  const [token, next] = expr ?? []
  if (!token) return
  const context = prefix + ":" + slot
  token.visited ??= new Set()
  if (token.visited.has(context)) return
  token.visited.add(context)

  const check = (value) => checkReference(app, { ...ref, expr: value })
  const key = token.text
  if (token.value !== undefined) {
    checkName(app, ref, token)
    return
  }
  if (!scope) {
    app.report(token, "Unresolved bridge mark " + key)
    return
  }
  if (key === "move" || key === "return") {
    check(expr.slice(1))
    return
  }
  if (key === "{") {
    check(token.body)
    return
  }
  if (key === "(") {
    check(parts(token.body)[slot ?? 0])
    return
  }
  if (key === "[") parts(token.body).forEach(check)
  const vector = key === "Vec" && ["new", "with_capacity"].includes(expr[2]?.text)
  if (key === "[" || vector) {
    ref.items?.forEach(check)
    return
  }
  if (key === "if" || key === "match") {
    checkBranches(app, ref, check)
    return
  }

  const field = expr
    .slice(0, 8)
    .map((part) => part.text)
    .join("")
  if (/^\w+(?:\.\w+|\[)*\.(?:glyph|symbol)\b(?!\()/.test(field)) return
  if (field.startsWith("group.names") && scope.params?.get("group")?.type === "MarkGroup") return
  if (/^(?:lab\.)?marks\.selected\b/.test(field)) return
  if (next?.text === "(") {
    checkProducer(app, ref, key)
    return
  }
  if (next?.text === "." && expr[3]?.text === "(" && expr[2].text !== "clone") {
    checkMethod(app, ref, expr[2].text)
    return
  }

  if (token.binding === null) return
  const binding = token.binding ?? app.constants.get(key)
  if (binding) {
    checkReference(app, { ...binding, prefix })
    return
  }
  const param = scope.params?.get(key)
  if (param) {
    checkCallers(app, scope.name, param.position, prefix)
    return
  }
  app.report(token, "Unresolved mark " + key)
}

function checkName(app, ref, token) {
  const value = token.value
  const variable = interpolation.exec(value)
  if (variable) {
    const [, prefix, key] = variable
    const expr = [{ text: key, at: token.at, binding: token.binding }]
    checkReference(app, { ...ref, prefix, expr })
    return
  }

  if (value === "" && ref.scope?.name === "status_symbol" && ref.scope.body.at(-1) === token) return
  if (ref.activity) {
    if (!app.aliases.has(value)) app.report(token, "Missing activity marker mapping for " + value)
    return
  }
  const name = (ref.prefix ?? "") + value
  if (!name) {
    app.report(token, "Empty mark name, supply a mark_catalog entry")
    return
  }
  if (!app.paths.has(name)) app.report(token, "Missing app-owned mark " + JSON.stringify(name))
}

function checkBranches(app, ref, check) {
  const { expr, slot } = ref
  const index = expr.findIndex((t) => t.text === "{")
  if (index < 0) {
    app.report(expr[0], "Unresolved mark expression")
    return
  }
  const body = expr[index].body
  if (expr[0].text === "if") {
    check(body)
    if (expr[index + 1]?.text === "else") check(expr.slice(index + 2))
    return
  }

  for (const [i, token] of body.entries()) {
    if (token.text !== "=>") continue
    if (slot !== undefined && body[i + 1]?.text === "return") continue
    const fallback = ref.scope.name === "row_option" && body[i - 1]?.text === "_"
    if (fallback && parts(body[i + 1]?.body ?? [])[slot]?.[0]?.value === "") continue
    check(body.slice(i + 1))
  }
}

function checkCallers(app, name, position, prefix) {
  const method = name.includes(".")
  for (const call of app.callers.get(name.split(".").at(-1)) ?? []) {
    if (!method && call.method) continue
    const index = position - Number(method && call.method)
    const expr = parts(call.tokens)[index]
    if (expr?.length) checkReference(app, { scope: call.scope, expr, prefix })
  }
}

function checkMethod(app, ref, method) {
  const owner = ref.expr[0].text
  const type = ref.scope.params?.get(owner)?.type
  if (type) {
    checkProducer(app, ref, type + "." + method)
    return
  }
  const choices = [...app.functions.keys()].filter((name) => name.endsWith("." + method))
  const exact = choices.find((name) => name.toLowerCase() === owner + "." + method)
  if (exact) {
    checkProducer(app, ref, exact)
    return
  }
  if (!choices.length) app.report(ref.expr[2], "Unresolved mark method " + method)
  for (const name of choices) checkProducer(app, ref, name)
}

function checkProducer(app, ref, name) {
  const scope = app.functions.get(name)
  if (!scope) {
    app.report(ref.expr[0], "Unresolved mark producer " + name)
    return
  }

  for (const group of groups(scope.body))
    for (const [i, token] of group.entries())
      if (token.text === "return") checkReference(app, { ...ref, scope, expr: group.slice(i + 1) })

  const body = scope.body
  const tail = body.at(-1)?.text
  let start = body.length - 1
  if (tail === "(") start--
  while (body[start - 1]?.text === ".") start -= 2
  if (tail === "{")
    start = body.findLastIndex(
      (t, i) => ["match", "if"].includes(t.text) && body[i - 1]?.text !== "else"
    )
  checkReference(app, { ...ref, scope, expr: body.slice(start) })
}

function indexBridge(app, tokens, activity, returnsIcon = false) {
  const add = (token) => {
    if (token?.value !== undefined) app.references.push({ expr: [token], activity })
  }

  for (const [i, token] of tokens.entries()) {
    if (token.body) {
      const producer = activity && token.text === "{" && tokens[i - 2]?.text === "executionIcon"
      indexBridge(app, token.body, activity, returnsIcon || producer)
    }
    if (returnsIcon && token.text === "return") bridgeValues(tokens, i + 1, add)
    const separator = tokens[i + 1]?.text
    const property = separator === ":" && (i === 0 || tokens[i - 1].text === ",")
    if (!property && separator !== "=") continue
    const key = token.value ?? token.text
    const fields = activity ? ["icon", "integrationIcon"] : ["symbol", "symbolName", "glyph"]
    if (fields.includes(key)) bridgeValues(tokens, i + 2, add)
    if (key !== (activity ? "builtinIcons" : "symbols")) continue
    const list = tokens[i + 2]?.text === "[" ? tokens[i + 2] : tokens[i + 4]?.body?.[0]
    for (const item of list?.body ?? []) {
      if (!activity) add(item)
      else if (item.body) add(parts(item.body)[1]?.[0])
    }
  }
}

const alternatives = new Set(["?", ":", "??", "||"])

function bridgeValues(tokens, start, add) {
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i]
    if ([",", ";", "case", "default"].includes(token.text)) break
    const previous = tokens[i - 1]
    if (i === start || alternatives.has(previous.text)) {
      if (token.text === "(") bridgeValues(token.body, 0, add)
      else add(token)
    } else if (previous.at !== token.at && !alternatives.has(token.text)) break
  }
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  const issues = auditIcons(process.argv[2])
  if (issues.length) {
    console.error(issues.join("\n"))
    process.exitCode = 1
  }
}

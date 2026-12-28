import fs from "node:fs"

const themeDirectory = new URL(
  "../../../packages/swift/CodevisorTheming/Sources/CodevisorTheming/Resources/Themes/",
  import.meta.url
)
const foregroundFlag = 0x01000000
const boldFlag = 0x02000000
const italicFlag = 0x04000000
const leafBonus = 10_000
const termBonus = 1_000
const componentBonus = 100
const characters = new Intl.Segmenter("en", { granularity: "grapheme" })

export function syntaxThemes() {
  const light = loadTheme("github-light.json")
  const dark = loadTheme("github-dark.json")

  return (language, capture) => {
    const root = rootScopes.get(language) ?? rootScopes.get("markdown")
    const stacks = captureScopes(capture).map((leaf) => [root, leaf])
    return [style(light, stacks), style(dark, stacks)]
  }
}

function loadTheme(name) {
  const path = new URL(name, themeDirectory)
  const document = JSON.parse(fs.readFileSync(path, "utf8"))
  return (document.tokenColors ?? document.settings ?? []).flatMap(compileRule)
}

function compileRule({ scope, settings }) {
  if (scope == null) return []
  const unstyled = settings?.foreground == null && settings?.fontStyle == null
  if (unstyled) return []

  const scopes = Array.isArray(scope) ? scope : [scope]
  const selectors = scopes
    .flatMap((value) => value.split(","))
    .map(compileSelector)
    .filter(Boolean)
  if (!selectors.length) return []

  const foreground = foregroundBits(settings.foreground)
  const traits = fontBits(settings.fontStyle)
  return selectors.map((selector) => ({ selector, foreground, traits }))
}

function foregroundBits(value) {
  if (value == null) return undefined
  const hex = value.trim()
  const short = /^#([\da-f]{3})[\da-f]?$/i.exec(hex)
  if (short) return foregroundFlag | Number.parseInt(short[1].replace(/./g, "$&$&"), 16)

  const full = /^#([\da-f]{6})(?:[\da-f]{2})?$/i.exec(hex)
  if (!full) throw new Error(`Unsupported syntax foreground: ${value}`)
  return foregroundFlag | Number.parseInt(full[1], 16)
}

function fontBits(value) {
  if (value == null) return undefined
  const traits = value.split(" ")
  const bold = traits.includes("bold") ? boldFlag : 0
  const italic = traits.includes("italic") ? italicFlag : 0
  return bold | italic
}

function compileSelector(source) {
  const value = source
    .trim()
    .replace(/^[LR]:/, "")
    .trim()
  const [pattern, ...exceptions] = value.split(" - ")
  const required = terms(pattern)
  if (!required.length) return undefined

  const excluded = exceptions.flatMap(terms)
  const specificity = required.reduce((score, term) => score + termScore(term), 0)
  return { required: required.toReversed(), excluded, specificity }
}

function terms(value) {
  return value.normalize().match(/[^\p{White_Space}]+/gu) ?? []
}

function termScore(term) {
  const components = term.split(".").filter(Boolean).length
  return termBonus + components * componentBonus + [...characters.segment(term)].length
}

function captureScopes(capture) {
  let category = normalizedCaptures.get(capture) ?? capture.normalize()
  const scopes = []
  while (true) {
    const mapped = textMateScopes.get(category)
    if (mapped) return scopes.concat(mapped)

    scopes.push(category)
    const dot = category.lastIndexOf(".")
    if (dot < 0) return scopes
    category = category.slice(0, dot)
  }
}

function style(rules, stacks) {
  let foreground
  let traits
  for (const rule of rules) {
    for (const stack of stacks) {
      const score = selectorScore(rule.selector, stack)
      if (score == null) continue

      foreground = select(foreground, rule.foreground, score)
      traits = select(traits, rule.traits, score)
    }
  }
  return (foreground?.value ?? 0) | (traits?.value ?? 0)
}

function select(current, value, score) {
  if (value == null) return current
  const wins = current == null || score >= current.score
  return wins ? { score, value } : current
}

function selectorScore({ required, excluded, specificity }, stack) {
  for (const term of excluded) {
    if (stack.some((scope) => matches(term, scope))) return undefined
  }

  let index = stack.length
  let score = specificity
  for (const term of required) {
    index = matchingIndex(term, stack, index)
    if (index < 0) return undefined
    if (index === stack.length - 1) score += leafBonus
  }
  return score
}

function matchingIndex(term, stack, before) {
  for (let index = before - 1; index >= 0; index--) {
    if (matches(term, stack[index])) return index
  }
  return -1
}

function matches(term, scope) {
  return term === "*" || scope === term || scope.startsWith(term + ".")
}

const rootScopes = new Map([
  ["bash", "source.shell"],
  ["c", "source.c"],
  ["cpp", "source.cpp"],
  ["css", "source.css"],
  ["diff", "source.diff"],
  ["go", "source.go"],
  ["html", "text.html.basic"],
  ["java", "source.java"],
  ["javascript", "source.js"],
  ["json", "source.json"],
  ["jsx", "source.js.jsx"],
  ["kotlin", "source.kotlin"],
  ["markdown", "text.html.markdown"],
  ["python", "source.python"],
  ["ruby", "source.ruby"],
  ["rust", "source.rust"],
  ["sql", "source.sql"],
  ["swift", "source.swift"],
  ["toml", "source.toml"],
  ["tsx", "source.tsx"],
  ["typescript", "source.ts"],
  ["yaml", "source.yaml"]
])

const normalizedCaptures = new Map([
  ["diff.plus", "markup.inserted"],
  ["diff.minus", "markup.deleted"],
  ["diff.delta", "markup.changed"],
  ["text.title", "markup.heading"],
  ["text.literal", "string"],
  ["markup.raw", "string"],
  ["text.uri", "markup.link"],
  ["text.reference", "markup.link"],
  ["markup.link.url", "markup.link"],
  ["text.strong", "markup.bold"],
  ["markup.strong", "markup.bold"],
  ["text.emphasis", "markup.italic"],
  ["markup.emphasis", "markup.italic"],
  ["constant.builtin", "constant"],
  ["constructor", "type"],
  ["variable.member", "property"],
  ["string.special.key", "property"],
  ["escape", "string.escape"]
])

const textMateScopes = new Map([
  ["comment", ["comment.line", "comment"]],
  ["comment.documentation", ["comment.block.documentation", "comment"]],
  ["keyword.function", ["storage.type.function", "keyword.control", "keyword"]],
  ["keyword.type", ["storage.type", "storage", "keyword"]],
  ["keyword.return", ["keyword.control.flow", "keyword.control", "keyword"]],
  ["keyword.import", ["keyword.control.import", "keyword.control", "keyword"]],
  ["keyword", ["keyword.control", "keyword"]],
  ["operator", ["keyword.operator", "operator"]],
  ["number", ["constant.numeric", "constant"]],
  ["boolean", ["constant.language.boolean", "constant.language", "constant"]],
  ["constant", ["constant.language", "constant"]],
  ["string", ["string.quoted", "string"]],
  ["string.special", ["string.interpolated", "string"]],
  ["string.escape", ["constant.character.escape", "constant"]],
  ["string.regex", ["string.regexp", "string"]],
  ["function", ["entity.name.function", "support.function", "function"]],
  ["function.call", ["support.function", "entity.name.function", "function"]],
  ["function.builtin", ["support.function.builtin", "support.function", "function"]],
  ["type", ["entity.name.type", "support.type", "type"]],
  ["type.builtin", ["support.type", "storage.type", "type"]],
  ["variable", ["variable.other", "variable"]],
  ["variable.builtin", ["variable.language", "variable"]],
  ["variable.parameter", ["variable.parameter", "variable"]],
  ["property", ["variable.other.property", "support.type.property-name", "property"]],
  ["attribute", ["entity.other.attribute-name", "support.type.property-name", "attribute"]],
  ["tag", ["entity.name.tag", "tag"]],
  ["label", ["entity.name.label", "label"]],
  ["namespace", ["entity.name.namespace", "namespace"]],
  ["punctuation.bracket", ["punctuation.definition", "punctuation"]],
  ["punctuation.delimiter", ["punctuation.separator", "punctuation"]],
  ["markup.heading", ["markup.heading", "entity.name.section"]],
  ["markup.link", ["markup.underline.link", "string.other.link"]],
  ["markup.inserted", ["markup.inserted.diff", "markup.inserted"]],
  ["markup.deleted", ["markup.deleted.diff", "markup.deleted"]],
  ["markup.changed", ["markup.changed.diff", "markup.changed"]],
  ["meta", ["meta.diff.header", "meta"]]
])

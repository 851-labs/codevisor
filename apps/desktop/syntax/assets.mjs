import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { grammar, languages, root } from "./grammars.mjs"
import { syntaxThemes } from "./theme.mjs"

const directory = join(root, "Resources/Queries")

function bases(name) {
  if (name === "cpp") return ["c", "cpp"]
  if (name === "tsx" || name === "typescript") return ["javascript", "typescript"]
  return [grammar(name)]
}

function read(base, kind) {
  const file = join(directory, base, kind + ".scm")
  if (!kind.startsWith("highlights") && !existsSync(file)) return ""
  const contents = readFileSync(file, "utf8")
  if (!contents.trim()) throw new Error("Empty syntax query for " + base + "/" + kind)
  return contents
}

export function queries(name) {
  if (!languages.includes(name)) throw new Error("Unknown syntax grammar")

  const source = (kind) =>
    bases(name)
      .map((base) => read(base, kind))
      .filter(Boolean)
      .join("\n")
  const fragments = [source("highlights")]
  if (["javascript", "jsx", "tsx"].includes(name))
    fragments.push(read("javascript", "highlights-jsx"))
  const highlights = fragments.join("\n")
  const locals = /#is(?:-not)?\?\s+local\b/.test(highlights) ? source("locals") : ""
  return { highlights, locals, injections: source("injections") }
}

function paints(name, source, style) {
  const captures = Array.from(source.matchAll(/@([a-zA-Z][\w.-]*)/g), (m) => m[1])
  const colors = []
  for (const capture of [...new Set(captures)].toSorted((a, b) =>
    Buffer.compare(Buffer.from(a), Buffer.from(b))
  )) {
    const [light, dark] = style(name === "markdown_inline" ? "markdown" : name, capture)
    if (light || dark) colors.push(`    {"${capture}", {${light}u, ${dark}u}},`)
  }
  return colors.join("\n")
}

function decimalDigits() {
  const digits = []
  for (let value = 128; value <= 0x10ffff; value++) {
    const character = String.fromCodePoint(value)
    if (/\p{Decimal_Number}/u.test(character)) digits.push(JSON.stringify(character))
  }
  return "constexpr Text decimalDigits[] = {" + digits.join(", ") + "};\n"
}

export function syntaxAssets() {
  const style = syntaxThemes()
  const colors = []
  const records = []
  for (const name of languages) {
    const { highlights, locals, injections } = queries(name)
    const rows = paints(name, highlights, style)
    const fields = [highlights, locals, injections]
      .map((s) => JSON.stringify(s).replaceAll("?", "\\?"))
      .join(", ")
    const table = "colors_" + name
    if (rows) colors.push(`constexpr Entry ${table}[] = {\n${rows}\n};`)
    const styles = rows ? `${table}, std::size(${table})` : "nullptr, 0"
    records.push(`    {"${name}", tree_sitter_${grammar(name)}, ${fields}, ${styles}},`)
  }
  return (
    decimalDigits() +
    colors.join("\n") +
    "\nconstexpr Language languages[] = {\n" +
    records.join("\n") +
    "\n};\n"
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  writeFileSync(process.argv[2], syntaxAssets())

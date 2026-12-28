import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const root = fileURLToPath(
  new URL("../../../packages/swift/CodeHighlighter/", import.meta.url)
)
export const vendor = join(root, "Vendor")
export const languages = [
  "bash",
  "c",
  "cpp",
  "css",
  "diff",
  "go",
  "html",
  "java",
  "javascript",
  "json",
  "jsx",
  "kotlin",
  "markdown",
  "markdown_inline",
  "python",
  "ruby",
  "rust",
  "sql",
  "swift",
  "toml",
  "tsx",
  "typescript",
  "yaml"
]

export function grammar(name) {
  return name === "jsx" ? "javascript" : name
}

function sources(name) {
  if (name === "markdown") return "markdown/tree-sitter-markdown/src"
  if (name === "markdown_inline") return "markdown/tree-sitter-markdown-inline/src"
  if (name === "tsx" || name === "typescript") return "typescript/" + name + "/src"
  return name + "/src"
}

export function syntaxNotices(read = (name) => readFileSync(join(root, name))) {
  return Buffer.concat([
    read("Resources/ThirdPartyNotices.txt"),
    Buffer.from("\n\n"),
    read("Vendor/runtime/lib/src/unicode/LICENSE")
  ])
}

function swiftScanner(directory) {
  const source = join(vendor, "swift/src")
  const path = join(directory, "swift-scanner.c")
  const scanner = readFileSync(join(source, "scanner.c"), "utf8")
    .replace('"tree_sitter/parser.h"', '"swift-parser.h"')
    .replace("1UL << FAKE_TRY_BANG", "UINT64_C(1) << FAKE_TRY_BANG")
    .replace("1 << suppressor", "UINT64_C(1) << suppressor")
  copyFileSync(join(source, "tree_sitter/parser.h"), join(directory, "swift-parser.h"))
  writeFileSync(path, scanner)
  return path
}

export function grammarFiles(directory) {
  const paths = ["runtime/lib/src/lib.c"]
  for (const lang of new Set(languages.map(grammar))) {
    const path = sources(lang)
    paths.push(path + "/parser.c")
    if (existsSync(join(vendor, path, "scanner.c"))) paths.push(path + "/scanner.c")
  }
  return paths.map((name) =>
    name === "swift/src/scanner.c" ? swiftScanner(directory) : join(vendor, name)
  )
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url) &&
  process.argv[2] === "--files"
)
  process.stdout.write(grammarFiles(process.argv[3]).join("\n") + "\n")

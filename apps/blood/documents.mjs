import { lstatSync, realpathSync } from "node:fs"
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path"

function contained(root, path) {
  if (!root || !isAbsolute(root) || root !== resolve(root) || dirname(root) === root) return false
  const name = relative(root, path)
  return name && !isAbsolute(name) && !name.split(sep).includes("..")
}

export function documentRoute(pane, workspace, checkouts) {
  const path = pane.resourceId
  if (
    pane.providerId !== "codevisor" ||
    pane.paneType !== "file" ||
    pane.resourceKind !== "file" ||
    pane.workspaceId !== workspace.id ||
    !workspace.createdAt ||
    !pane.createdAt ||
    !workspace.serverId ||
    !workspace.projectId ||
    (pane.resourceServerId != null && pane.resourceServerId !== workspace.serverId) ||
    typeof path !== "string" ||
    !isAbsolute(path) ||
    path !== resolve(path) ||
    /\p{Cc}/u.test(path)
  )
    return undefined
  const candidates = checkouts
    .filter(
      (c) =>
        c.serverId === workspace.serverId &&
        c.projectId === workspace.projectId &&
        !c.retiredAt &&
        typeof c.path === "string" &&
        c.id &&
        c.createdAt &&
        contained(c.path, path)
    )
    .toSorted((a, b) => b.path.length - a.path.length)
  const root = candidates[0]
  if (!root || candidates[1]?.path.length === root.path.length) return undefined
  return {
    id: "file:" + pane.id,
    path,
    root: root.path,
    checkout: root.id,
    checkoutCreated: root.createdAt,
    projectId: workspace.projectId,
    serverId: workspace.serverId,
    workspaceId: workspace.id,
    workspaceCreated: workspace.createdAt,
    pane: pane.id,
    createdAt: pane.createdAt
  }
}

export function documentTab(route) {
  const title = basename(route.path)
  return { id: route.id, title, kind: "file", format: extname(title).slice(1).toLowerCase() }
}

const textFormats = new Set([
  "txt",
  "text",
  "log",
  "md",
  "markdown",
  "mdx",
  "rst",
  "org",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "jsonc",
  "xml",
  "yaml",
  "yml",
  "toml",
  "ini",
  "conf",
  "rs",
  "swift",
  "blood",
  "js",
  "jsx",
  "ts",
  "tsx",
  "mjs",
  "cjs",
  "mts",
  "cts",
  "vue",
  "svelte",
  "css",
  "scss",
  "html",
  "htm",
  "svg",
  "c",
  "h",
  "hpp",
  "cc",
  "cpp",
  "m",
  "mm",
  "py",
  "rb",
  "go",
  "zig",
  "java",
  "kt",
  "scala",
  "cs",
  "php",
  "lua",
  "dart",
  "pl",
  "sql",
  "sh",
  "fish",
  "bash",
  "zsh",
  "diff",
  "patch",
  "lock"
])
const textFiles = new Set([
  "readme",
  "license",
  "makefile",
  "dockerfile",
  "justfile",
  "codeowners",
  ".gitignore",
  ".gitattributes",
  ".editorconfig"
])

export function documentRequest(route) {
  const { title, format } = documentTab(route)
  if (!textFormats.has(format) && !textFiles.has(title.toLowerCase()))
    throw new Error("Unsupported file format")
  if (!contained(route.root, route.path) || realpathSync.native(route.path) !== route.path)
    throw new Error("The open document moved")
  const meta = lstatSync(route.path)
  if (!meta.isFile() || meta.nlink !== 1 || meta.size > 131072)
    throw new Error("The open document is not a regular file")
  return "fs/document?" + new URLSearchParams({ path: route.path })
}

export function documentReply(route, value) {
  if (
    value.path !== route.path ||
    typeof value.content !== "string" ||
    value.content.startsWith("%PDF-") ||
    value.content.includes("\0") ||
    Buffer.byteLength(value.content) > 131072 ||
    value.content.split("\n", 2001).length > 2000
  )
    throw new Error("This file cannot be previewed as text")
  return { route: route.id, ok: true, document: value.content.replaceAll("\r\n", "\n") }
}

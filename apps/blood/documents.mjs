import { lstatSync, realpathSync } from "node:fs"
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path"

import { validId } from "./records.mjs"
import { imageFile } from "./workspace-image.mjs"

function checkoutPath(path) {
  return (
    typeof path === "string" &&
    isAbsolute(path) &&
    path === resolve(path) &&
    dirname(path) !== path &&
    !/\p{Cc}/u.test(path)
  )
}

function contained(root, path) {
  if (!checkoutPath(root)) return false
  const name = relative(root, path)
  return name && !isAbsolute(name) && !name.split(sep).includes("..")
}

export function localCheckout(workspace, checkouts, id) {
  if (!validId(id)) return undefined
  const key = id.toLowerCase()
  const sameId = (row) => typeof row?.id === "string" && row.id.toLowerCase() === key
  const matches = checkouts.filter(sameId)
  if (matches.length !== 1 || matches[0].id !== id) return undefined

  const [checkout] = matches
  if (!checkout.createdAt || checkout.retiredAt != null || !checkoutPath(checkout.path))
    return undefined
  if (checkout.serverId !== workspace.serverId || checkout.projectId !== workspace.projectId)
    return undefined

  const sameRoot = (row) =>
    row !== checkout &&
    row?.serverId === checkout.serverId &&
    row.retiredAt == null &&
    row.path === checkout.path
  if (checkouts.some(sameRoot)) return undefined
  return checkout
}

function matchesPaneCheckout(id, root, workspace, checkouts) {
  if (id == null || id === root.id) return true
  if (id !== workspace.defaultCheckoutId) return false

  const fallback = localCheckout(workspace, checkouts, id)
  if (!fallback) return false
  return workspace.rootDirectory == null || workspace.rootDirectory === fallback.path
}

export function containingCheckout(path, workspace, checkouts) {
  const containsFile = (row) =>
    row?.serverId === workspace.serverId && row.retiredAt == null && contained(row.path, path)
  const candidates = checkouts
    .filter(containsFile)
    .toSorted((a, b) => b.path.length - a.path.length)
  const root = candidates[0]
  if (!root || candidates[1]?.path.length === root.path.length) return undefined
  if (localCheckout(workspace, checkouts, root.id) !== root) return undefined
  return root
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

  const root = containingCheckout(path, workspace, checkouts)
  if (!root || !matchesPaneCheckout(pane.checkoutId, root, workspace, checkouts)) return undefined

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
  const tab = { id: route.id, title, kind: "file", format: fileFormat(title) }
  if (imageFile(title)) tab.raster = true
  else if (!textFile(title)) tab.unsupported = true
  return tab
}

function fileFormat(title) {
  return extname(title).slice(1).toLowerCase()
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

export function textFile(title) {
  if (typeof title !== "string" || /[\\/\p{Cc}]/u.test(title)) return false
  return textFormats.has(fileFormat(title)) || textFiles.has(title.toLowerCase())
}

export function documentRequest(route) {
  if (!textFile(basename(route.path))) throw new Error("Unsupported file format")
  if (!contained(route.root, route.path) || realpathSync.native(route.path) !== route.path)
    throw new Error("The open document moved")
  const meta = lstatSync(route.path)
  if (!meta.isFile() || meta.nlink !== 1 || meta.size > 131072)
    throw new Error("The open document is not a regular file")
  return "fs/document?" + new URLSearchParams({ path: route.path })
}

export function documentReply(route, value) {
  if (
    typeof route.path !== "string" ||
    value.path !== route.path ||
    typeof value.content !== "string" ||
    value.content.startsWith("%PDF-") ||
    value.content.includes("\0") ||
    Buffer.byteLength(value.content) > 131072 ||
    value.content.split("\n", 2001).length > 2000
  )
    throw new Error("This file cannot be previewed as text")
  return {
    route: route.id,
    ok: true,
    document: value.content.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n")
  }
}

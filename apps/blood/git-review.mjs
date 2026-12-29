import { diff, isDeepStrictEqual } from "node:util"

import { checkoutIdentity } from "./delivery-rules.mjs"
import { projectDetails } from "./details.mjs"
import { branchComparison, selectBase } from "./review-bases.mjs"
import { projectNavigation, unique } from "./workspaces.mjs"

const routePattern =
  /^review:(uncommitted|unstaged|staged|branch|lastTurn):(tree:\d{1,4})(?::([1-9]\d{0,14}):(0|[1-9]\d{0,2}):(0|[1-9]\d{0,4}))?$/
const pair = /^(?:[0-9a-f]{40}\.\.[0-9a-f]{40}|[0-9a-f]{64}\.\.[0-9a-f]{64})$/

export function reviewRoute(route) {
  return routePattern.test(route) || selectBase.test(route)
}

function check(ok) {
  if (!ok) throw new Error("Git comparison unavailable")
}

function filePath(path) {
  check(
    typeof path === "string" &&
      path.isWellFormed() &&
      Buffer.byteLength(path) <= 4096 &&
      !/[\\\p{Cc}\p{Bidi_Control}]/u.test(path) &&
      path.split("/").every((part) => part && part !== "." && part !== "..")
  )
  return path
}

function validateFile(file, names) {
  const { path, oldPath, status, fingerprint, oldText, newText, omitted } = file
  check(!names.has(filePath(path)) && typeof fingerprint === "string" && pair.test(fingerprint))
  names.add(path)
  check(["added", "modified", "deleted", "renamed"].includes(status))
  if (status === "renamed") check(filePath(oldPath) !== path)
  else check(oldPath === undefined)
  if (omitted !== undefined) {
    check(omitted === "binary" || omitted === "tooLarge")
    check(oldText === null && newText === null)
  } else {
    check((oldText === null) === (status === "added"))
    check((newText === null) === (status === "deleted"))
    for (const text of [oldText, newText]) {
      if (text !== null)
        check(typeof text === "string" && text.isWellFormed() && Buffer.byteLength(text) <= 1048576)
    }
  }
  return { path, old_path: oldPath ?? "", status, fingerprint }
}

function summary(result, mode, scope, batch) {
  check(result.mode === mode && result.repositoryRoot === scope.path)
  check(typeof result.revision === "string" && pair.test(result.revision))
  check(!result.unchanged && typeof result.truncated === "boolean")
  check(Array.isArray(result.files) && result.files.length <= 300)
  const base = mode === "branch" ? filePath(result.base) : ""
  const names = new Set()
  const files = result.files.map((file) => validateFile(file, names))
  check(Buffer.byteLength(JSON.stringify(files)) <= 512 * 1024)
  return { mode, batch, files, base, truncated: result.truncated }
}

function lines(text) {
  return text?.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

function expand(parts, first) {
  let old = first
  let next = first
  const rows = []
  let previous = -1
  for (let i = 0; i < parts.length; i++) {
    const [change, raw] = parts[i]
    const before = change === -1 ? 0 : old++
    const after = change === 1 ? 0 : next++
    if (!change && !parts.slice(Math.max(0, i - 3), i + 4).some(([kind]) => kind)) continue
    if (i !== previous + 1) rows.push({ kind: "gap", text: "…" })
    previous = i
    let kind = "context"
    if (change === 1) kind = "removed"
    if (change === -1) kind = "added"
    const text = raw
      .replace(/\n$/, "")
      .replace(/\t/g, "    ")
      .replace(
        /[\p{Cc}\p{Bidi_Control}]/gu,
        (char) => "\\u" + char.codePointAt(0).toString(16).padStart(4, "0")
      )
    rows.push({ before, after, kind, text })
    if (!raw.endsWith("\n")) rows.push({ kind: "note", text: "No newline at end of file" })
  }
  return rows
}

function paginate(rows) {
  const pages = []
  let group = []
  let bytes = 0
  for (const row of rows) {
    const length = Buffer.byteLength(JSON.stringify(row)) + 1
    if (group.length >= 160 || bytes + length > 256 * 1024) {
      pages.push(group)
      group = []
      bytes = 0
    }
    group.push(row)
    bytes += length
  }
  if (group.length) pages.push(group)
  return pages
}

function render(file) {
  if (!file) return { pages: [], notice: "No changes" }
  if (file.omitted === "binary") return { pages: [], notice: "Binary file" }
  const large = { pages: [], notice: "Too large to preview" }
  if (file.omitted || [file.oldText, file.newText].some((text) => text?.includes("\0")))
    return large
  const a = lines(file.oldText)
  const b = lines(file.newText)
  let start = 0
  while (start < a.length && a[start] === b[start]) start++
  if (start === a.length && start === b.length) return { pages: [], notice: "No text changes" }
  let end = 0
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++
  start = Math.max(0, start - 3)
  end = Math.max(0, end - 3)
  const left = a.slice(start, a.length - end)
  const right = b.slice(start, b.length - end)
  if (
    left.length + right.length > 20000 ||
    left.length * right.length > 4000000 ||
    [...left, ...right].some((line) => line.length > 4096)
  )
    return large
  const rows = expand(diff(left, right), start + 1)
  const added = rows.filter((row) => row.kind === "added").length
  const removed = rows.filter((row) => row.kind === "removed").length
  return { pages: paginate(rows), notice: "", added, removed }
}

export function gitReview(inspector, info, get) {
  let latest
  let batch = 0

  async function scope(root) {
    const listing = await get("navigation")
    const owner = inspector.owner(root, projectNavigation(info, listing).routes)
    projectDetails(owner, listing)
    const checkout = unique(listing.checkouts).find((row) => row.id === owner.checkout)
    const project = unique(listing.projects).find((row) => row.id === owner.project)
    check(project && checkout && checkout.createdAt === owner.checkoutCreated)
    const path = checkout.path
    return {
      root,
      owner,
      projectCreated: project.createdAt,
      projectBase: project.worktreeBase,
      path,
      identity: checkoutIdentity(path)
    }
  }

  return async (route) => {
    const selection = selectBase.exec(route)
    const match = selection ? [route, "branch", selection[1]] : routePattern.exec(route)
    check(match)
    const [, mode, root, token, file = "0", offset = "0"] = match
    const index = Number(file)
    const page = Number(offset)
    if (!token) {
      const old = latest
      const selected = selection && old?.header.bases?.[Number(selection[3])]
      if (selection)
        check(selected && old.header.batch === Number(selection[2]) && old.scope.root === root)
      latest = undefined
      const serial = ++batch
      const start = await scope(root)
      if (selected) check(isDeepStrictEqual(old.scope, start))
      const query = new URLSearchParams({ path: start.path, mode })
      let choices
      let result
      if (mode === "branch") {
        choices = await branchComparison(get, start, selected)
        result = choices.result
      } else {
        result = await get("fs/git/diff?" + query)
        check(result)
      }
      const header = result
        ? summary(result, mode, start, serial)
        : {
            mode,
            batch: serial,
            files: [],
            base: choices.base,
            truncated: false,
            unavailable: true
          }
      if (choices) {
        header.bases = choices.choices
        header.partial = choices.partial
      }
      const current = await scope(root)
      check(serial === batch && isDeepStrictEqual(current, start))
      latest = { header, scope: start, files: result?.files ?? [] }
    } else {
      const saved = latest
      check(
        saved?.header.batch === Number(token) &&
          saved.header.mode === mode &&
          saved.scope.root === root
      )
      check(index < saved.files.length && isDeepStrictEqual(await scope(root), saved.scope))
      check(saved === latest)
    }
    if (latest.index !== index) {
      latest.view = render(latest.files[index])
      latest.index = index
    }
    const { pages, notice, added = 0, removed = 0 } = latest.view
    check(page === 0 || page < pages.length)
    const review = {
      ...latest.header,
      added,
      removed,
      index,
      page,
      pages: pages.length,
      notice,
      rows: pages[page] ?? []
    }
    return { route, ok: true, review }
  }
}

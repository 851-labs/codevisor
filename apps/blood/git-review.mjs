import { diff, isDeepStrictEqual } from "node:util"

import { checkoutIdentity } from "./delivery-rules.mjs"
import { projectDetails } from "./details.mjs"
import { branchComparison, selectable, verifyBase } from "./review-bases.mjs"
import { projectNavigation, unique } from "./workspaces.mjs"

const tabLimit = 8
const interrupted = Symbol("interrupted")
const routePattern =
  /^review:(?:tab:([1-9]\d{0,14}):)?(uncommitted|unstaged|staged|branch|lastTurn):(tree:\d{1,4}|@folder:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})(?::(poll:)?([1-9]\d{0,14}):(0|[1-9]\d{0,2}):(0|[1-9]\d{0,4}))?$/
const selectBase =
  /^review:(?:tab:([1-9]\d{0,14}):)?branch:(tree:\d{1,4}|@folder:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):base:([1-9]\d{0,14}):(0|[1-9]\d{0,3})$/
const pair = /^(?:[0-9a-f]{40}\.\.[0-9a-f]{40}|[0-9a-f]{64}\.\.[0-9a-f]{64})$/

export function reviewRoute(route) {
  return parseRoute(route) !== undefined
}

export function gitReview(inspector, info, get) {
  const tabs = new Map()
  const pending = new Map()
  let panel
  let batch = 0

  return async (route) => {
    const request = parseRoute(route)
    check(request)
    const { tab } = request
    let saved = panel
    if (tab) saved = tabs.get(tab)
    validateRequest(request, saved)

    pending.set(tab, request)
    try {
      const { snapshot, review } = await read(request, saved)
      current(request)
      if (tab) remember(tab, snapshot)
      else panel = snapshot
      return { route, ok: true, review }
    } finally {
      if (pending.get(tab) === request) pending.delete(tab)
    }
  }

  function current(request) {
    check(pending.get(request.tab) === request)
  }

  function remember(tab, snapshot) {
    tabs.delete(tab)
    tabs.set(tab, snapshot)
    if (tabs.size <= tabLimit) return

    const oldest = tabs.keys().next().value
    tabs.delete(oldest)
    pending.delete(oldest)
  }

  async function read(request, saved) {
    const { kind, mode } = request
    const start = await scope(request, kind === "page" ? saved.scope : undefined)
    current(request)
    if (kind === "page") return show(saved, request.index, request.page)
    if (request.batch) check(sameCheckout(saved.scope, start))

    const selected = selectedBase(request, saved, start)
    const previous = kind === "poll" ? saved : undefined
    const options = await branches(request, start, selected, previous)
    current(request)
    if (options === interrupted) return unavailable(request, start, previous)

    const path = comparisonPath(start.path, mode, options, previous)
    const result = await gitRequest(request, path)
    await scope(request, start)
    current(request)

    if (result === interrupted) {
      check(sameComparison(previous, start, options))
      return unavailable(request, start, previous)
    }

    if (result) verifyBase(options, result, request.tab)
    if (result?.unchanged === true) {
      validateUnchanged(result, previous, mode)
      if (sameComparison(previous, start, options)) return unchanged(previous, request)
      const header = { ...previous.header, batch: ++batch, base: result.base ?? "" }
      const refreshed = createSnapshot(header, start, selected, options, previous)
      const { index, page, view } = previous
      return show({ ...refreshed, index, view }, index, page)
    }
    const header = comparisonHeader(mode, ++batch, start, options, result)
    const next = createSnapshot(header, start, selected, options, result)
    return restoreSelection(next, previous)
  }

  async function unavailable(request, start, previous) {
    check(isDeepStrictEqual(previous.scope, start))
    const verified = await branches(request, start, previous.selected, previous)
    check(verified !== interrupted && sameComparison(previous, start, verified))
    return unchanged(previous, request, true)
  }

  async function branches(request, start, selected, previous) {
    if (request.mode !== "branch") return undefined
    const path = "fs/git/refs?" + new URLSearchParams({ path: start.path })
    const refs = await gitRequest(request, path)
    await scope(request, start)
    current(request)
    if (refs === interrupted) return interrupted
    return branchComparison(refs, start, {
      tab: request.tab,
      choosing: request.kind === "base",
      selected,
      previous
    })
  }

  async function gitRequest(request, path) {
    let result
    try {
      result = await get(path)
    } catch (error) {
      if (error instanceof SyntaxError || error?.name === "AbortError") throw error
      if (!request.tab && request.mode === "branch" && request.kind === "load") return undefined
      if (request.kind === "poll" && transient(error)) return interrupted
      throw error
    }
    check(result)
    return result
  }

  async function scope(request, expected) {
    current(request)
    const listing = await get("navigation")
    const { root } = request
    const owner = inspector.owner(root, projectNavigation(info, listing).routes, listing)
    const checkout = unique(listing.checkouts).find((row) => row.id === owner.checkout)
    const project = unique(listing.projects).find((row) => row.id === owner.project)
    check(project && checkout && checkout.createdAt === owner.checkoutCreated)
    check(typeof project.createdAt === "string")
    projectDetails({ ...owner, projectCreated: project.createdAt }, listing)
    const workspace = unique(listing.workspaces).find((row) => row.id === owner.workspace)
    const path = checkout.path
    const fallback = workspace.defaultCheckoutId === checkout.id ? workspace.git : undefined
    const git = checkout.git ?? fallback
    const location = project.locations?.find((row) => row.serverId === owner.server)
    const observed = {
      root,
      path,
      owner: {
        ...owner,
        projectCreated: project.createdAt,
        location: location?.id,
        locationCreated: location?.createdAt,
        folder: location?.folderPath,
        worktree: checkout.worktreeId,
        defaultCheckout: workspace.defaultCheckoutId,
        identity: checkoutIdentity(path, info)
      },
      head: [git?.branch, git?.detachedHead],
      projectBase: structuredClone(project.worktreeBase)
    }
    if (expected) check(isDeepStrictEqual(observed, expected))
    return observed
  }
}

function parseRoute(route) {
  if (typeof route !== "string") return undefined
  const selection = selectBase.exec(route)
  if (selection) {
    const [, tab, root, batch, choice] = selection
    if (!tab && root.startsWith("@")) return undefined
    return { tab, root, mode: "branch", kind: "base", batch: Number(batch), choice: Number(choice) }
  }

  const match = routePattern.exec(route)
  if (!match) return undefined
  const [, tab, mode, root, poll, batch, index, page] = match
  if (!tab && root.startsWith("@")) return undefined
  if (!batch) return { tab, mode, root, kind: "load" }
  if (poll && !tab) return undefined
  const kind = poll ? "poll" : "page"
  return { tab, mode, root, kind, batch: Number(batch), index: Number(index), page: Number(page) }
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
  check(result.unchanged === undefined || result.unchanged === false)
  check(typeof result.truncated === "boolean")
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

function validateRequest(request, saved) {
  const { kind, batch, mode, root, index, page } = request
  if (kind === "load") return
  check(saved?.header.batch === batch && saved.header.mode === mode && saved.scope.root === root)
  if (kind === "base") check(saved.header.bases?.[request.choice])
  if (kind === "page") check(index < saved.files.length)
  if (kind === "poll") check(saved.revision && index === saved.index && page === saved.page)
}

function selectedBase(request, saved, start) {
  if (request.kind === "base") return saved.header.bases[request.choice]
  if (!request.tab || !saved?.selected) return undefined
  return sameCheckout(saved.scope, start) ? saved.selected : undefined
}

function sameCheckout(saved, start) {
  return (
    saved.root === start.root &&
    saved.path === start.path &&
    isDeepStrictEqual(saved.owner, start.owner)
  )
}

function sameComparison(previous, scope, options) {
  return (
    isDeepStrictEqual(previous.scope, scope) &&
    previous.currentBranch === options?.currentBranch &&
    previous.defaultBase === options?.defaultBase
  )
}

function transient(error) {
  if (error?.status !== undefined) return [408, 429, 502, 503, 504].includes(error.status)
  if (error?.name === "TimeoutError") return true
  return [
    "ECONNRESET",
    "ETIMEDOUT",
    "EPIPE",
    "UND_ERR_SOCKET",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT"
  ].includes(error?.code ?? error?.cause?.code)
}

export function remoteComparison(route, path) {
  if (route.startsWith("fs/git/refs?"))
    return route === "fs/git/refs?" + new URLSearchParams({ path })
  if (!route.startsWith("fs/git/diff?")) return false
  const query = new URLSearchParams(route.slice(route.indexOf("?") + 1))
  const mode = query.get("mode")
  if (!["branch", "uncommitted", "unstaged", "staged", "lastTurn"].includes(mode)) return false
  const base = query.get("base")
  if (base !== null && (mode !== "branch" || !selectable(base))) return false
  const revision = query.get("revision")
  if (revision !== null && !pair.test(revision)) return false
  return comparisonPath(path, mode, { base }, revision && { revision }) === route
}

function comparisonPath(path, mode, options, previous) {
  const query = new URLSearchParams({ path, mode })
  if (options?.base) query.set("base", options.base)
  if (previous) query.set("revision", previous.revision)
  return "fs/git/diff?" + query
}

function validateUnchanged(result, previous, mode) {
  check(previous && result.mode === mode && result.repositoryRoot === previous.scope.path)
  check(result.revision === previous.revision && result.truncated === false)
  check(Array.isArray(result.files) && result.files.length === 0)
}

function unchanged(previous, { mode, batch, index, page }, unavailable = false) {
  const review = { mode, batch, index, page, unchanged: true }
  if (unavailable) review.unavailable = true
  return { snapshot: previous, review }
}

function comparisonHeader(mode, batch, scope, options, result) {
  if (result) return summary(result, mode, scope, batch)
  return { mode, batch, files: [], base: options.base, truncated: false, unavailable: true }
}

function createSnapshot(header, scope, selected, options, result) {
  if (options) {
    selected = options.override
    header.base_override = Boolean(selected)
    header.bases = options.choices
    header.partial = options.partial
  }
  return {
    header,
    scope,
    selected,
    files: result?.files ?? [],
    revision: result?.revision,
    currentBranch: options?.currentBranch,
    defaultBase: options?.defaultBase
  }
}

function restoreSelection(snapshot, previous) {
  const path = previous?.files[previous.index]?.path
  const index = snapshot.files.findIndex((file) => file.path === path)
  if (index < 0) return show(snapshot, 0, 0)
  return show(snapshot, index, previous.page, true)
}

function show(snapshot, index, page, restoring = false) {
  let view = snapshot.view
  if (snapshot.index !== index) view = render(snapshot.files[index])
  const { pages, notice, added = 0, removed = 0 } = view
  if (restoring && page >= pages.length) page = 0
  check(page === 0 || page < pages.length)
  const review = {
    ...snapshot.header,
    added,
    removed,
    index,
    page,
    pages: pages.length,
    notice,
    rows: pages[page] ?? []
  }
  return { snapshot: { ...snapshot, index, page, view }, review }
}

import { randomUUID } from "node:crypto"

const pageRows = 128
const pageBytes = 768 * 1024
const placeholder = "00000000-0000-4000-8000-000000000000"

export function projectRoute(route) {
  return /^@project-page:[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(
    route
  )
}

function bytes(value) {
  return Buffer.byteLength(JSON.stringify(value))
}

function overflow(list) {
  return list?.length > pageRows || (list?.length > 0 && bytes(list) > 128 * 1024)
}

function largePage(page) {
  return overflow(page?.projects) || overflow(page?.project_stars)
}

function header(page) {
  return { ...page, projects: [], project_stars: [] }
}

export function sidebarPacket(reply) {
  if (!largePage(reply.project_page)) return reply
  return { ...reply, project_page: header(reply.project_page), project_next: placeholder }
}

function* blocks(key, values = []) {
  let part = []
  let size = 0
  for (const value of values) {
    const cost = bytes(value) + 1
    if (cost > pageBytes) throw new Error("Project entry too large")
    if (part.length === pageRows || size + cost > pageBytes) {
      yield { [key]: part }
      part = []
      size = 0
    }
    part.push(value)
    size += cost
  }
  if (part.length) yield { [key]: part }
}

function* choices(page) {
  yield* blocks("choices", page.projects)
  yield* blocks("stars", page.project_stars)
}

function* settings(rows) {
  let group = []
  for (const row of rows) {
    if (row.locations.length <= pageRows) {
      group.push(row)
      continue
    }
    group.push({ ...row, locations: row.locations.slice(0, pageRows) })
    yield* blocks("rows", group)
    group = []
    for (const part of blocks("locations", row.locations.slice(pageRows)))
      yield { owner: row.id, ...part }
  }
  yield* blocks("rows", group)
}

export function projectPackets() {
  let pending

  function attach(value, parts) {
    const token = randomUUID()
    pending = { token, parts, current: parts.next() }
    return { ...value, project_next: token }
  }

  function take(route) {
    if (!pending || route !== "@project-page:" + pending.token) return { route, ok: false }
    const { parts, current } = pending
    pending = undefined
    const next = parts.next()
    const reply = { route, ok: true, ...current.value }
    if (next.done) return reply
    const token = randomUUID()
    pending = { token, parts, current: next }
    return { ...reply, project_next: token }
  }

  function launch(value) {
    if (!largePage(value)) return value
    return attach(header(value), choices(value))
  }

  function pack(value) {
    if (!value?.ok) return value
    if (largePage(value.project_page))
      return attach(
        { ...value, project_page: header(value.project_page) },
        choices(value.project_page)
      )
    if (
      overflow(value.project_rows) ||
      value.project_rows?.some((r) => r.locations.length > pageRows)
    )
      return attach({ ...value, project_rows: [] }, settings(value.project_rows))
    if (overflow(value.bot_projects?.rows))
      return attach(
        { ...value, bot_projects: { ...value.bot_projects, rows: [] } },
        blocks("bots", value.bot_projects.rows)
      )
    if (value.route === "@project-star" && overflow(value.project_stars))
      return attach({ ...value, project_stars: [] }, blocks("stars", value.project_stars))
    return value
  }

  function wrap(action) {
    return action ? async (route) => pack(await action(route)) : undefined
  }

  return { launch, pack, take, wrap }
}

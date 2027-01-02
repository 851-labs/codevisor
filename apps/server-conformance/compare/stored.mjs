import { DatabaseSync } from "node:sqlite"
import { setTimeout as sleep } from "node:timers/promises"

import { named } from "./changing.mjs"
import { firstTable, tablesLeftOut } from "./left-out.mjs"

const ERASES_WITHIN_MS = 30_000

const sql = {
  attachOne: "attach ? as one",
  attachOther: "attach ? as other",
  tables: `select name from one.sqlite_master
    where type = 'table' and name not like 'sqlite_%' and name not like '%_fts%'
    order by name`,
  erasing: "select count(*) as left from session_erasures",
  events: "select kind, payload from session_events where session_id = ? order by revision",
  keys: "select name from pragma_table_info(?, 'one') where pk > 0 order by pk",
  only: (table, here, there) =>
    `select * from ${here}.${table} except select * from ${there}.${table}`
}

export const untilErased = async (database) => {
  const db = new DatabaseSync(database, { readOnly: true, timeout: 5_000 })
  const giveUpAt = Date.now() + ERASES_WITHIN_MS
  while (db.prepare(sql.erasing).get().left > 0 && Date.now() < giveUpAt) await sleep(100)
  db.close()
}

export const differingRows = (one, other, twins) => {
  const db = new DatabaseSync(":memory:")
  db.prepare(sql.attachOne).run(one.database)
  db.prepare(sql.attachOther).run(other.database)
  const tables = db
    .prepare(sql.tables)
    .all()
    .map(({ name }) => name)
    .filter((name) => tablesLeftOut[name] === undefined)
    .toSorted((a, b) => Number(b === firstTable) - Number(a === firstTable))
  const found = tables.flatMap((table) => {
    const only = (here, there, { names }) =>
      db
        .prepare(sql.only(table, here, there))
        .all()
        .map((row) => named(names, readable(row)))
    const rows = [only("one", "other", one), only("other", "one", other)]
    const pairs = paired(...rows, keysOf(db, table), twins)
    return pairs.map((pair) => ({ table, ...pair }))
  })
  db.close()
  return found
}

export const chatEvents = ({ database, names }, chats) => {
  const db = new DatabaseSync(database)
  const events = chats.map((chat) => {
    const rows = chat === undefined ? [] : db.prepare(sql.events).all(chat)
    return named(names, withoutRepeats(rows))
  })
  db.close()
  return events
}

const withoutRepeats = (events) => {
  let queue
  return events.map(readable).filter(({ kind, payload }) => {
    if (kind !== "session.queue.updated") return true
    const before = queue
    queue = JSON.stringify(payload.queue)
    return queue !== before
  })
}

const keysOf = (db, table) =>
  db
    .prepare(sql.keys)
    .all(table)
    .map(({ name }) => name)

const paired = (ones, others, keys, twins) => {
  const keyOf = (row) => keys.map((name) => String(row[name])).join(" ")
  const waiting = new Map(others.map((row) => [keyOf(row), row]))
  const alone = []
  const pairs = []
  for (const row of ones) {
    const key = twins.named(keyOf(row))
    const same = waiting.get(key)
    if (same === undefined) alone.push(row)
    else pairs.push({ key, rows: [row, same] })
    waiting.delete(key)
  }
  const left = [...waiting.values()].toSorted(byContent)
  return [
    ...pairs,
    ...alone.toSorted(byContent).map((row) => ({ key: keyOf(row), rows: [row, left.shift()] })),
    ...left.map((row) => ({ key: keyOf(row), rows: [undefined, row] }))
  ]
}

const byContent = (a, b) => text(a).localeCompare(text(b))
const text = (row) =>
  JSON.stringify(row).replaceAll(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "")

const readable = (row) =>
  Object.fromEntries(Object.entries(row).map(([name, value]) => [name, opened(value)]))

const opened = (value) => {
  if (value instanceof Uint8Array) return `${value.length} bytes`
  if (typeof value !== "string" || !/^[[{]/.test(value)) return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

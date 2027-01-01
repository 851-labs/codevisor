import { createHash } from "node:crypto"
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"

const [before, after] = process.argv.slice(2)
if (after === undefined) {
  console.error("Use: node compare-folders.mjs <home before> <home after>")
  process.exit(1)
}

const DATABASE = ".codevisor/data/codevisor-server.sqlite"
const FOLDERS = ["codevisor", "projects", ".codevisor/data/attachments", ".codevisor/data/skills"]
const SHOWN = 5
const TABLES =
  "select name from sqlite_schema where type = 'table' and sql not like '%without rowid%' order by name"
const COLUMNS = "select name from pragma_table_info(?)"
const open = (home) => new DatabaseSync(join(resolve(home), DATABASE), { readOnly: true })

const problems = compareDatabases() + compareFolders()
console.log(problems === 0 ? "Everything is there" : `${problems} differences to explain`)

function compareDatabases() {
  const [old, now] = [open(before), open(after)]
  let found = 0
  for (const table of tablesOf(old)) {
    if (!tablesOf(now).includes(table)) {
      console.log(`${table}: gone`)
      found += 1
      continue
    }
    const columns = columnsOf(old, table).filter((name) => columnsOf(now, table).includes(name))
    found += compareTable(old, now, table, columns)
  }
  old.close()
  now.close()
  return found
}

function compareTable(old, now, table, columns) {
  const [left, right] = [old, now].map((db) => rowsOf(db, table, columns))
  const counts = { same: 0, changed: 0, gone: 0, added: 0 }
  const examples = []
  let [a, b] = [left.next(), right.next()]
  while (!a.done || !b.done) {
    const order = compareKeys(a, b)
    if (order === 0) {
      const names = columns.filter((name) => !isSame(a.value.row[name], b.value.row[name]))
      if (names.length === 0) counts.same += 1
      else {
        counts.changed += 1
        if (examples.length < SHOWN) examples.push(`${a.value.key}: ${names.join(", ")}`)
      }
      a = left.next()
      b = right.next()
    } else if (order < 0) {
      counts.gone += 1
      if (examples.length < SHOWN) examples.push(`${a.value.key}: gone`)
      a = left.next()
    } else {
      counts.added += 1
      b = right.next()
    }
  }
  const lost = counts.changed + counts.gone
  if (lost + counts.added === 0) return 0
  console.log(
    `${table}: ${JSON.stringify(counts)}${examples.map((text) => `\n    ${text}`).join("")}`
  )
  return lost === 0 ? 0 : 1
}

function* rowsOf(db, table, columns) {
  const names = columns.map((name) => `"${name}"`).join(", ")
  const everyRow = `select rowid as "the rowid", ${names} from "${table}" order by rowid`
  const statement = db.prepare(everyRow)
  statement.setReadBigInts(true)
  for (const row of statement.iterate()) yield { key: row["the rowid"], row }
}

function compareKeys(a, b) {
  if (a.done) return 1
  if (b.done) return -1
  if (a.value.key === b.value.key) return 0
  return a.value.key < b.value.key ? -1 : 1
}

function isSame(a, b) {
  if (a instanceof Uint8Array && b instanceof Uint8Array) return Buffer.compare(a, b) === 0
  return a === b
}

function tablesOf(db) {
  const rows = db.prepare(TABLES).all()
  return rows.map(({ name }) => name).filter((name) => !name.startsWith("sqlite_"))
}

function columnsOf(db, table) {
  return db
    .prepare(COLUMNS)
    .all(table)
    .map(({ name }) => name)
}

function compareFolders() {
  let found = 0
  for (const folder of FOLDERS) {
    const [old, now] = [filesIn(join(before, folder)), filesIn(join(after, folder))]
    const gone = [...old.keys()].filter((name) => !now.has(name))
    const changed = [...old].filter(([name, hash]) => now.has(name) && now.get(name) !== hash)
    const added = [...now.keys()].filter((name) => !old.has(name))
    console.log(
      `${folder}: ${old.size} files, ${gone.length} gone, ${changed.length} changed, ${added.length} added`
    )
    for (const name of [...gone, ...changed.map(([known]) => known)].slice(0, SHOWN))
      console.log(`    ${name}`)
    found += gone.length + changed.length === 0 ? 0 : 1
  }
  return found
}

function filesIn(root) {
  const files = new Map()
  const walk = (folder) => {
    let names = []
    try {
      names = readdirSync(folder)
    } catch {
      return
    }
    for (const name of names) {
      const path = join(folder, name)
      const info = lstatSync(path)
      if (info.isDirectory()) walk(path)
      else files.set(relative(root, path), fingerprint(path, info))
    }
  }
  walk(root)
  return files
}

function fingerprint(path, info) {
  if (info.isSymbolicLink()) return readlinkSync(path)
  if (!info.isFile()) return "special"
  return createHash("sha256").update(readFileSync(path)).digest("hex")
}

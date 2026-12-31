import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const home = homedir()
const server = join(home, ".codevisor/data/codevisor-server.sqlite")
const client = join(home, "Library/Application Support/Codevisor/client.sqlite")

const snapshot = {
  app: appInfo(),
  serverRows: rows(server),
  clientRows: rows(client),
  clientValues: clientValues(),
  preferences: preferences(),
  keychain: keychain(),
  permissions: permissions(),
  files: {
    ...files(join(home, ".codevisor/data")),
    ...files(join(home, "Library/Application Support/Codevisor")),
    ...files(join(home, "Library/Application Support/com.851labs.HerdMan"), 3)
  },
  agent: agent()
}
writeFileSync(process.argv[2], JSON.stringify(snapshot, null, 2))

function output(program, args) {
  const result = spawnSync(program, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  return result.status === 0 ? result.stdout : undefined
}

function appInfo() {
  const app = "/Applications/Codevisor.app"
  const requirement = spawnSync("codesign", ["-d", "-r-", app], { encoding: "utf8" }).stdout.trim()
  const isWhole = spawnSync("codesign", ["--verify", "--deep", "--strict", app]).status === 0
  const build = output("plutil", [
    "-extract",
    "CFBundleVersion",
    "raw",
    join(app, "Contents/Info.plist")
  ])
  return { build: build?.trim(), requirement, isWhole }
}

function rows(database) {
  if (!existsSync(database)) return undefined
  const ask = (sql) => output("sqlite3", ["-readonly", database, sql])
  const tables = ask(
    "select name from sqlite_master where type = 'table' and name not like 'sqlite_%'"
  )
  if (tables === undefined) return { integrity: "unreadable" }
  const names = tables.trim().split("\n").filter(Boolean)
  const counts = names.map((name) => [name, Number(ask(`select count(*) from "${name}"`))])
  return { integrity: ask("pragma integrity_check").trim(), ...Object.fromEntries(counts) }
}

function clientValues() {
  const text = output("sqlite3", ["-readonly", "-json", client, "select * from client_values"])
  if (text === undefined || text.trim() === "") return {}
  return Object.fromEntries(
    JSON.parse(text).map((row) => [Object.values(row)[0], fingerprint(JSON.stringify(row))])
  )
}

function preferences() {
  const text = output("sh", [
    "-c",
    "defaults export com.851labs.HerdMan - | plutil -convert xml1 -o - -"
  ])
  if (text === undefined) return {}
  const keys = [...text.matchAll(/^\t<key>(.*)<\/key>\n([\s\S]*?)(?=^\t<key>|^<\/dict>)/gm)]
  return Object.fromEntries(keys.map(([, key, value]) => [key, fingerprint(value)]))
}

function keychain() {
  const text = output("security", ["dump-keychain"]) ?? ""
  const services = [...text.matchAll(/"svce"<blob>="((?:com\.851labs|com\.codevisor)[^"]*)"/g)]
  return services.map(([, name]) => name).toSorted((a, b) => a.localeCompare(b))
}

function permissions() {
  const sql =
    "select service, client, auth_value, hex(csreq) from access where client like '%codevisor%' or client like '%HerdMan%' order by 1, 2"
  const databases = [
    "/Library/Application Support/com.apple.TCC/TCC.db",
    join(home, "Library/Application Support/com.apple.TCC/TCC.db")
  ]
  return databases.flatMap((database) => {
    const text = output("sudo", ["-n", "sqlite3", "-readonly", database, sql])
    return text === undefined
      ? [`${database}: not readable`]
      : text.trim().split("\n").filter(Boolean)
  })
}

function files(folder, depth = 2) {
  if (!existsSync(folder)) return {}
  return Object.fromEntries(
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) return depth > 0 ? Object.entries(files(path, depth - 1)) : []
      if (!entry.isFile() || /-(wal|shm)$/.test(entry.name)) return []
      return [
        [
          path.replace(home, "~"),
          statSync(path).size < 50_000_000 ? fingerprint(readFileSync(path)) : "large"
        ]
      ]
    })
  )
}

function agent() {
  const uid = execFileSync("id", ["-u"], { encoding: "utf8" }).trim()
  const text = output("launchctl", ["print", `gui/${uid}/com.851labs.Codevisor.ServerAgent`])
  return text === undefined ? "not registered" : /state = (\w+)/.exec(text)?.[1]
}

function fingerprint(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 12)
}

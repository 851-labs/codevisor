import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { hostname, tmpdir, userInfo } from "node:os"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as wait } from "node:timers/promises"
import { parseArgs } from "node:util"

const { values, positionals } = parseArgs({ allowPositionals: true, options: { keep: { type: "string" } } })
if (positionals.length !== 1) throw new Error("Say which program to try")
const program = resolve(positionals[0])
const PRODUCT = "codevisor"
const PATIENCE_MS = 60_000
const QUIET_MS = 8_000
const PRIVATE = ["Maren Lindqvist", "Merger with Norrland Bank", "Tell nobody that we sell in March", "sk-ant-made-up-0123456789abcdef"]
const NUMBERS = /^\d+(\.\d+){0,2}$/
const FUNCTION = /^(main|unknown|(client|ui|kit|std)\.[\w.]+|(blood_|cv_)\w+)$/
const SHAPE = {
  event_id: /^[0-9a-f]{32}$/,
  platform: /^other$/,
  level: /^error$/,
  environment: /^development$/,
  release: /^codevisor-client@\d+\.\d+\.\d+$/,
  dist: /^\d+$/,
  tags: { runtime: /^client$/, update_channel: /^(alpha|stable)$/, server_version: /^(unknown|\d+\.\d+\.\d+)$/, feature_flags: /^[A-Za-z,]*$/ },
  contexts: {
    os: { name: /^(Linux|Windows|macOS)$/, version: NUMBERS },
    device: { arch: /^(x86_64|arm64)$/ },
    gpu: { name: /^(Unknown|AMD|Intel|NVIDIA|Software|Apple)$/ }
  },
  sdk: { name: /^codevisor\.client$/, version: /^1$/, settings: { infer_ip: /^never$/ } },
  user: { geo: { region: /^not recorded$/ } },
  breadcrumbs: [{ category: /^ui$/, message: /^[a-z]+( [a-z.]+)?$/ }],
  exception: { values: [{ type: /^[A-Za-z]+$/, stacktrace: { frames: [{ function: FUNCTION, instruction_addr: /^0x[0-9a-f]{1,8}$/, in_app: /^true$/ }] } }] }
}
const HEADERS = new Set(["accept", "accept-encoding", "connection", "content-length", "content-type", "host"])
const waitForOthersSql = "PRAGMA busy_timeout = 5000"
const saveSettingsSql = "INSERT OR REPLACE INTO client_values (key, value, updated_at) VALUES ('settings', CAST(? AS BLOB), ?)"
const countMarksSql = "SELECT count(*) AS n FROM client_metadata"

const work = mkdtempSync(join(tmpdir(), "reports-"))
const running = new Set()
try {
  await Promise.all([
    tells("trap", "BloodTrap"),
    tells("crash", "NativeCrash", values.keep),
    tells("hang", "WindowHang"),
    keepsQuiet(),
    survivesAnUpdate()
  ])
  console.log("The reports say what broke, and nothing about who it was")
} finally {
  for (const app of running) app.kill("SIGKILL")
  await wait(500)
  rmSync(work, { recursive: true, force: true, maxRetries: 5 })
}

async function tells(name, fault, keep) {
  const person = await somebody(name, true)
  const receiver = await listen([503, 200])
  try {
    const broken = person.open({ port: receiver.port, breaks: fault })
    await until(`${name} is written down`, () => person.report() !== "")
    if (fault === "WindowHang") await person.close(broken)
    else await broken.ended
    assert.equal(receiver.asked.length, 0, `${name} was sent before the next start`)
    assert.match(person.report(), /^\{[a-z0-9":,[\]]+\}$/, `${name} left more than numbers on the disk`)

    const next = person.open({ port: receiver.port })
    await until(`${name} arrives after a refusal`, () => receiver.asked.length === 2)
    const event = look(receiver.asked[1], fault, person)
    assert.equal(receiver.asked[0].body.split("\n").length, 3)
    await until(`${name} is gone from the disk`, () => person.waiting().length === 0)
    await person.close(next)
    if (keep !== undefined) writeFileSync(keep, receiver.asked[1].raw)
    const frames = event.exception.values[0].stacktrace.frames.map((frame) => frame.function)
    console.log(`${name}: ${event.release} ${JSON.stringify(event.contexts)}\n  ${frames.slice(-6).join(" > ")}`)
  } finally {
    receiver.close()
  }
}

async function survivesAnUpdate() {
  const person = await somebody("updated", true)
  const receiver = await listen([200])
  try {
    await person.open({ port: receiver.port, breaks: "NativeCrash" }).ended
    const record = JSON.parse(person.report())
    person.rewrite(JSON.stringify({ ...record, build: record.build + 1 }))
    const next = person.open({ port: receiver.port })
    await until("the crash of another build arrives", () => receiver.asked.length === 1)
    const event = JSON.parse(receiver.asked[0].body.split("\n")[2])
    hasShape(event, SHAPE, "event")
    assert.equal(event.dist, String(record.build + 1))
    const { frames } = event.exception.values[0].stacktrace
    assert.ok(frames.length > 0 && frames.every((frame) => frame.function === "unknown"))
    await person.close(next)
    console.log("updated: the crash of another build names that build and the places in it")
  } finally {
    receiver.close()
  }
}

async function keepsQuiet() {
  const person = await somebody("quiet", true)
  const receiver = await listen([200])
  try {
    await person.open({ port: receiver.port, breaks: "NativeCrash" }).ended
    assert.notEqual(person.report(), "")
    person.choose(false)
    const next = person.open({ port: receiver.port })
    await until("the report of somebody who said no is deleted", () => person.waiting().length === 0)
    await wait(QUIET_MS)
    assert.equal(receiver.asked.length, 0, "a report was sent without consent")
    await person.close(next)
    console.log("quiet: switched off, so the report is deleted and nobody hears of it")
  } finally {
    receiver.close()
  }
}

function look(request, fault, person) {
  assert.equal(`${request.method} ${request.url}`, "POST /api/1/envelope/")
  for (const name of Object.keys(request.headers)) assert.ok(HEADERS.has(name), `The header ${name} isn't needed`)
  const everything = `${JSON.stringify(request.headers)}\n${request.body}`
  const names = [hostname(), userInfo().username].filter((name) => name !== PRODUCT)
  for (const secret of [...PRIVATE, person.home, ...names]) {
    assert.ok(!everything.includes(secret), `The report tells ${secret}`)
  }
  const [head, kind, text] = request.body.split("\n")
  const event = JSON.parse(text)
  assert.deepEqual(JSON.parse(head), { event_id: event.event_id })
  assert.deepEqual(JSON.parse(kind), { type: "event" })
  hasShape(event, SHAPE, "event")
  assert.equal(event.exception.values[0].type, fault)
  const frames = event.exception.values[0].stacktrace.frames.map((frame) => frame.function)
  const placeOfFault = fault === "BloodTrap" ? /^client\./ : /^cv_trial_break$/
  assert.ok(frames.some((name) => placeOfFault.test(name)), `${fault} doesn't name its place: ${frames}`)
  return event
}

function hasShape(value, shape, place) {
  if (shape instanceof RegExp) {
    assert.match(String(value), shape, place)
    return
  }
  if (Array.isArray(shape)) {
    assert.ok(Array.isArray(value) && value.length > 0 && value.length <= 64, place)
    for (const one of value) hasShape(one, shape[0], place)
    return
  }
  assert.deepEqual(Object.keys(value).filter((name) => !name.startsWith("flag_")).toSorted(), Object.keys(shape).toSorted(), place)
  for (const [name, part] of Object.entries(shape)) hasShape(value[name], part, `${place}.${name}`)
}

async function somebody(name, shares) {
  const home = join(work, name, PRIVATE[0])
  const data = join(home, PRIVATE[1])
  const own = join(home, "own")
  for (const folder of [data, own, join(home, "Local"), join(home, "Roaming")]) mkdirSync(folder, { recursive: true })
  const person = {
    home,
    waiting: () => readdirSync(own).filter((file) => file.startsWith("trial-report.")),
    report: () => (existsSync(join(own, "trial-report")) ? readFileSync(join(own, "trial-report"), "utf8") : ""),
    rewrite: (text) => writeFileSync(join(own, "trial-report"), text),
    open(trial) {
      const words = ["--server-data", data, "--cache", join(home, "cache"), "--client-data", own, "--headless"]
      const env = {
        ...process.env,
        HOME: home, CFFIXED_USER_HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "Local"), APPDATA: join(home, "Roaming"),
        USER: PRIVATE[0], UI_GPU: "software",
        CODEVISOR_REPORT_TRIAL: trial === undefined ? "" : JSON.stringify(trial)
      }
      const app = spawn(program, words, { cwd: home, env, stdio: "ignore" })
      app.ended = new Promise((done) => app.once("exit", done))
      running.add(app)
      void app.ended.then(() => running.delete(app))
      return app
    },
    async close(app) {
      app.kill("SIGTERM")
      await app.ended
    },
    choose(isOn) {
      const file = new DatabaseSync(join(own, "client.sqlite"))
      const settings = { hasCompletedOnboarding: true, shareAnalytics: false, shareCrashReports: isOn, note: PRIVATE[2], key: PRIVATE[3] }
      file.exec(waitForOthersSql)
      file.prepare(saveSettingsSql).run(JSON.stringify(settings), new Date().toISOString())
      file.close()
    }
  }
  const first = person.open()
  await until(`the profile of ${name} is there`, () => hasTables(join(own, "client.sqlite")))
  await person.close(first)
  person.choose(shares)
  return person
}

function hasTables(path) {
  if (!existsSync(path)) return false
  const file = new DatabaseSync(path, { readOnly: true })
  try {
    return file.prepare(countMarksSql).get().n > 0
  } catch {
    return false
  } finally {
    file.close()
  }
}

function listen(answers) {
  const asked = []
  const server = createServer((socket) => {
    let raw = Buffer.alloc(0)
    socket.on("error", () => socket.destroy())
    socket.on("data", (part) => {
      raw = Buffer.concat([raw, part])
      const request = readRequest(raw)
      if (request === undefined) return
      asked.push(request)
      raw = Buffer.alloc(0)
      socket.end(`HTTP/1.1 ${answers[asked.length - 1] ?? 200} Answer\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`)
    })
  })
  return new Promise((ready) => {
    server.listen(0, "127.0.0.1", () => ready({ asked, port: server.address().port, close: () => server.close() }))
  })
}

function readRequest(raw) {
  const end = raw.indexOf("\r\n\r\n")
  if (end < 0) return undefined
  const [first, ...lines] = raw.subarray(0, end).toString("latin1").split("\r\n")
  const headers = Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]))
  const body = raw.subarray(end + 4)
  if (body.length < Number(headers["content-length"] ?? 0)) return undefined
  const [method, url] = first.split(" ")
  return { method, url, headers, body: body.toString("utf8"), raw }
}

async function until(what, holds) {
  for (const end = Date.now() + PATIENCE_MS; Date.now() < end; await wait(50)) if (holds()) return
  throw new Error(`Waited too long until ${what}`)
}

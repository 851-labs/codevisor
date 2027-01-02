import assert from "node:assert/strict"
import * as fs from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { Effect } from "effect"

import { startBloodRunner, startNodeRunner } from "./blood-runner.mjs"
import { isAnyPlaying } from "./playing.mjs"
import { windowsAgents } from "./windows-agents.mjs"

const patience = 20_000
const scenarioLimit = 30_000
const quietFor = 120
const quitUnheard = /[^"]*\/bin\/[-\w]+ exited unexpectedly/g
const profileFolder =
  /[^"= ]*[\\/]+(?:codevisor-antigravity[\\/]+[0-9a-f]{16}|harness-launch[\\/]+antigravity)[\\/]+gemini/g
const gatewayFile = /[^"]*codevisor-gateway[-\w]*\.ts/g
const messageId = /msg_[0-9a-f]{12}[0-9A-Za-z]{14}/g
const invalidParams = -32602
const uuid = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g
const moment = /20[2-9]\d-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const programs = {
  antigravity: "agy",
  "claude-code": "claude",
  cursor: "cursor-agent",
  "grok-build": "grok",
  "muse-code": "muse"
}
const programsOf = (harness, script) => script.programs ?? [programs[harness] ?? harness]
const protocols = {
  antigravity: "antigravity",
  "claude-code": "claude",
  codex: "codex",
  "muse-code": "muse",
  opencode: "opencode",
  pi: "pi"
}
const protocolOf = (harness) => protocols[harness] ?? "acp"

const writeInto = (base, files) => {
  for (const [name, contents] of Object.entries(files ?? {})) {
    const path = join(base, name)
    fs.mkdirSync(dirname(path), { recursive: true })
    fs.writeFileSync(path, contents)
  }
}

const program = (path, lines) => {
  fs.writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o755 })
}

const unixAgents = (bin, names, fake) => {
  for (const name of names) {
    program(join(bin, name), ["#!/bin/sh", `exec "${process.execPath}" "${fake}" "$@"`])
  }
  const shell = join(bin, "shell")
  program(shell, ["#!/bin/sh", "exec /usr/bin/env"])
  return { PATH: `${bin}:/usr/bin:/bin`, SHELL: shell }
}

const makeHome = (base, harness, script) => {
  const home = join(base, "home")
  const bin = join(base, "bin")
  const folder = join(base, "project")
  for (const path of [home, bin, folder]) fs.mkdirSync(path)
  const protocol = protocolOf(harness)
  const fake = fileURLToPath(new URL(`./fake-${protocol}.mjs`, import.meta.url))
  const names = programsOf(harness, script)
  const agents =
    process.platform === "win32"
      ? windowsAgents(bin, names, fake, home, folder)
      : unixAgents(bin, names, fake)
  writeInto(base, script.files)
  fs.writeFileSync(join(base, "script.json"), JSON.stringify(script))
  const env = {
    ...agents,
    HOME: home,
    HIDDEN: "shown",
    OPENAI_API_KEY: "key",
    CODEVISOR_DATA_DIR: join(base, "data"),
    FAKE_AGENT_SCRIPT: join(base, "script.json"),
    FAKE_AGENT_LOG: join(base, "log.jsonl")
  }
  return { base, home, folder, env }
}

const starters = { node: startNodeRunner, blood: startBloodRunner }

const settled = (value) => JSON.parse(JSON.stringify(value ?? null))

const failureOf = (error) => ({
  operation: error.operation,
  message: error.message,
  authRequired: error.authRequired,
  conversationMissing: error.conversationMissing,
  timedOut: error.timedOut,
  modeUnavailable: error.modeUnavailable,
  modes: error.modes
})

const openSide = (name, harness, script) => {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), `agents-${name}-`)))
  const place = makeHome(base, harness, script)
  const events = []
  const steps = []
  const route = "events"
  const sink = Object.assign(() => Promise.resolve(), { route })
  const keep = (event, saveReceipt) => {
    events.push(settled({ kind: event.kind, subject: event.subjectId, payload: event.payload }))
    saveReceipt?.()
  }
  const wire = []
  const start = () =>
    starters[name](join(base, "data"), {
      env: place.env,
      sinkFor: () => keep,
      onReceived: ({ type }) => wire.push(type)
    })
  let runner = start()

  const side = {
    ...place,
    name,
    events,
    steps,
    wire,
    sink,
    get agents() {
      return runner.agents
    },
    log: () => {
      const path = place.env.FAKE_AGENT_LOG
      if (!fs.existsSync(path)) return []
      return fs
        .readFileSync(path, "utf8")
        .split("\n")
        .slice(0, -1)
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line))
    },
    heardAndSaid: () => events.length + side.log().length,
    ask: (effect) =>
      Effect.runPromise(Effect.result(effect)).then((result) =>
        settled(
          result._tag === "Success"
            ? { value: result.success }
            : { failure: failureOf(result.failure) }
        )
      ),
    until: async (what, isDone) => {
      const giveUpAt = Date.now() + patience
      while (!isDone()) {
        if (Date.now() > giveUpAt) {
          const seen = JSON.stringify({ events, log: side.log() }, null, 1)
          throw new Error(`${name} never got to: ${what}\n${seen.slice(-6000)}`)
        }
        await sleep(5)
      }
    },
    untilEvent: (what, matches, count = 1) =>
      side.until(what, () => events.filter(matches).length >= count),
    untilAsked: (method, count = 1) =>
      side.until(
        `${method} is asked`,
        () => side.log().filter((entry) => entry.method === method).length >= count
      ),
    untilQuiet: async () => {
      let seen = -1
      while (seen !== side.heardAndSaid() || isAnyPlaying(place.env.FAKE_AGENT_LOG)) {
        seen = side.heardAndSaid()
        await sleep(quietFor)
      }
    },
    restart: async (stop) => {
      stop(runner)
      await runner.process.exited
      runner = start()
    },
    close: async () => {
      runner.close()
      await runner.process.exited
      await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 5 })
    }
  }
  return side
}

const plain = (side, value) =>
  JSON.parse(
    JSON.stringify(value ?? null)
      .replaceAll(gatewayFile, "<gateway>")
      .replaceAll(profileFolder, "<profile>")
      .replaceAll(quitUnheard, "ACP connection closed")
      .replaceAll(pathToFileURL(side.base).href, "file:///<base>")
      .replaceAll(JSON.stringify(side.base).slice(1, -1), "<base>")
      .replaceAll(side.base, "<base>")
      .replaceAll(uuid, "<id>")
      .replaceAll(messageId, "<message>")
      .replaceAll(moment, "<moment>")
  )

const sorted = (entries) =>
  entries.toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))

const inTime = async (name, work, side) => {
  const timer = Promise.withResolvers()
  const limit = setTimeout(() => {
    const seen = JSON.stringify(
      { events: side.events.slice(-6), log: side.log().slice(-6) },
      null,
      1
    )
    timer.reject(new Error(`${name} never got to the end\n${seen}`))
  }, scenarioLimit)
  try {
    return await Promise.race([work, timer.promise])
  } finally {
    clearTimeout(limit)
  }
}

const playSide = async (side, act) => {
  const outcome = await inTime(side.name, act(side), side)
  await side.untilQuiet()
  return outcome
}

const untilLevel = async ([one, other]) => {
  const giveUpAt = Date.now() + patience / 4
  while (one.heardAndSaid() !== other.heardAndSaid() && Date.now() < giveUpAt) await sleep(5)
}

const recordOf = (side, outcome) => {
  const asked = plain(side, side.log().map(withoutDetail).map(orderedKeys))
  return { ...plain(side, { outcome, events: side.events }), asked: sorted(asked) }
}

const withoutDetail = (entry) => {
  if (entry.error?.code !== invalidParams) return entry
  const { code, message } = entry.error
  return { ...entry, error: { code, message } }
}

const orderedKeys = (value) => {
  if (Array.isArray(value)) return value.map(orderedKeys)
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(
    Object.keys(value)
      .toSorted()
      .map((key) => [key, orderedKeys(value[key])])
  )
}

let played = 0

const dumpFor = (harness, sides) => {
  const folder = process.env.CONFORMANCE_DUMP
  if (folder === undefined) return
  played += 1
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(join(folder, `${harness}-${played}.json`), JSON.stringify(sides, null, 1))
}

export const sameOnBoth = async (harness, script, act) => {
  const sides = ["node", "blood"].map((name) => openSide(name, harness, script))
  try {
    const outcomes = await Promise.all(sides.map((side) => playSide(side, act)))
    await untilLevel(sides)
    const [node, blood] = sides.map((side, at) => recordOf(side, outcomes[at]))
    dumpFor(harness, { node, blood })
    assert.deepEqual(blood.outcome, node.outcome)
    assert.deepEqual(blood.events, node.events)
    assert.deepEqual(blood.asked, node.asked)
    return node
  } finally {
    await Promise.all(sides.map((side) => side.close()))
  }
}

const playAlone = async (name, harness, script, act) => {
  const side = openSide(name, harness, script)
  try {
    await playSide(side, act)
  } finally {
    await side.close()
  }
}

export const onEach = async (names, harness, script, act) => {
  await Promise.all(names.map((name) => playAlone(name, harness, script, act)))
}

import assert from "node:assert/strict"
import * as fs from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { pathToFileURL } from "node:url"

import { startBloodRunner, startNodeRunner } from "./blood-runner.mjs"
import { windowsTerminalTools, windowsTerminalEnvironment } from "./windows-terminals.mjs"

const bin = process.platform === "win32" ? windowsTerminalTools() : undefined
const shell = bin ? join(bin, "sh.exe") : "/bin/sh"
export const catProgram = bin ? join(bin, "cat.exe") : "/bin/cat"

const fromRunner = createRequire(new URL("../../../packages/runner/package.json", import.meta.url))
const { Effect } = await import(pathToFileURL(fromRunner.resolve("effect")).href)

const ids = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g
const WAIT_MS = bin ? 60_000 : 20_000

export const until = async (check, what) => {
  const end = Date.now() + WAIT_MS
  while (Date.now() < end) {
    const found = await check()
    if (found) return found
    await sleep(10)
  }
  throw new Error(`Timed out waiting for ${what}`)
}

const run = (effect) => Effect.runPromise(effect)

export const outcome = (effect) =>
  run(effect).then(
    (value) => ({ value }),
    ({ _tag, operation, message }) => ({ failure: { _tag, operation, message } })
  )

const textOf = (frames) =>
  frames
    .filter(({ type }) => type === "output")
    .map(({ data }) => data)
    .join("")

const viewer = async (terminals, terminalId, last = 0) => {
  const frames = []
  const disconnect = await run(terminals.connectTerminal(terminalId, last, (f) => frames.push(f)))
  const text = () => textOf(frames)
  return {
    frames,
    disconnect,
    text,
    saw: (wanted) => until(() => text().includes(wanted), JSON.stringify(wanted)),
    ended: () => until(() => frames.find(({ type }) => type === "exit"), "the exit frame"),
    kinds: () => summaryOf(frames)
  }
}

const summaryOf = (frames) => {
  const kinds = []
  for (const { type, seq: _seq, data, ...rest } of frames) {
    const same = kinds.at(-1)
    if (type === "output" && same?.type === "output" && !rest.reset) same.data += data
    else kinds.push(type === "output" ? { type, data, ...rest } : { type, ...rest })
  }
  return kinds
}

export const inOrder = (frames) => {
  const numbers = frames.filter(({ type }) => type !== "size").map(({ seq }) => seq)
  return numbers.every((seq, at) => at === 0 || seq === numbers[at - 1] + 1)
}

const paneOn = (terminals, terminalId) => {
  let clientSeq = 0
  const send = (frame) => {
    clientSeq += 1
    return outcome(
      terminals.handleClientFrame(terminalId, { clientId: "mac", clientSeq, ...frame })
    )
  }
  return {
    terminalId,
    send,
    type: (data) => send({ type: "input", data }),
    view: (last) => viewer(terminals, terminalId, last),
    screen: (format = "text") => outcome(terminals.readScreen(terminalId, format))
  }
}

const bench = (runner, root) => {
  const { terminals } = runner
  const titles = []
  terminals.subscribeTitles((sessionId, status) => titles.push([sessionId, status]))
  return {
    root,
    runner,
    terminals,
    titles,
    create: (request) => outcome(terminals.createTerminal({ ...usual(root), ...request })),
    open: async (request, env) => {
      const made = await run(terminals.createTerminal({ ...usual(root), ...request }, env))
      return paneOn(terminals, made.terminalId)
    },
    script: async (script, request, env) => {
      const wanted = { ...usual(root), shell, args: ["-c", script], ...request }
      const made = await run(terminals.createTerminal(wanted, env))
      return paneOn(terminals, made.terminalId)
    }
  }
}

const usual = (root) => ({ sessionId: "chat:pane", cwd: root, cols: 80, rows: 24 })

const cleaned = (value, root) =>
  JSON.parse(
    JSON.stringify(value ?? null)
      .replaceAll(pathToFileURL(root).href, "<root-url>")
      .replaceAll(JSON.stringify(root).slice(1, -1), "<root>")
      .replaceAll(root, "<root>")
      .replaceAll(ids, "<id>")
      .replace(/]8;id=\d+-/g, (value) => (bin ? "]8;id=<process>-" : value))
  )

const starters = { node: startNodeRunner, blood: startBloodRunner }

export const startComparingTerminals = () => {
  let base = ""
  let cases = 0

  before(() => {
    base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "blood-terminals-")))
  })
  after(() => fs.rmSync(base, { recursive: true, force: true }))

  const settingFor = (number, kind) => {
    const root = join(base, `${number}-${kind[0]}`, "case")
    const home = join(root, "home")
    fs.mkdirSync(home, { recursive: true })
    const env = { PATH: process.env.PATH, HOME: home, TMPDIR: base, LANG: "en_US.UTF-8" }
    if (bin) Object.assign(env, windowsTerminalEnvironment(home, bin))
    const start = (options = {}) =>
      starters[kind](join(root, "data"), { ...options, env: { ...env, ...options.env } })
    fs.mkdirSync(join(root, "data"))
    return { root, home, start }
  }

  const act = async (number, kind, body, options) => {
    const setting = settingFor(number, kind)
    const runner = setting.start(options())
    try {
      await runner.started
      return cleaned(await body({ ...setting, ...bench(runner, setting.root) }), setting.root)
    } finally {
      runner.close()
      await runner.process.exited
    }
  }

  const same = async (body, options = () => ({})) => {
    cases += 1
    const number = cases
    const kinds = Object.keys(starters)
    const [expected, actual] = await Promise.all(
      kinds.map((kind) => act(number, kind, body, options))
    )
    assert.deepEqual(actual, expected)
    return expected
  }
  return { same }
}

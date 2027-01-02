import * as fs from "node:fs"

import { whilePlaying, whileWaiting } from "./playing.mjs"

export const script = JSON.parse(fs.readFileSync(process.env.FAKE_AGENT_SCRIPT, "utf8"))
export const log = (entry) =>
  fs.appendFileSync(process.env.FAKE_AGENT_LOG, `${JSON.stringify(entry)}\n`)
const args = process.argv.slice(2)

export const answerProbe = () => {
  if (!args.includes("--help") && !args.includes("--version")) return

  log({ probed: args })
  console.log(script.help ?? "fake 1.0.0 --trust --approve")
  process.exit(script.probeStatus ?? 0)
}

const valueAfter = (flag) => args[args.indexOf(flag) + 1]

export const describeStart = (names, fileFlags = []) => {
  const files = fileFlags.filter((flag) => args.includes(flag))
  log({
    started: args,
    folder: process.cwd(),
    env: Object.fromEntries(names.map((name) => [name, process.env[name] ?? null])),
    files: files.map((flag) => fs.readFileSync(valueAfter(flag), "utf8"))
  })
}

export const dieIfTold = () => {
  if (script.dies === undefined) return

  fs.writeSync(2, script.dies)
  process.exit(1)
}

export const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const asked = new Map()
const heard = new Map()

export const waitFor = (name) => {
  if ((heard.get(name) ?? 0) > 0) {
    heard.set(name, heard.get(name) - 1)
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    asked.set(name, [...(asked.get(name) ?? []), resolve])
  })
}

export const noteHeard = (name) => {
  const waiting = asked.get(name) ?? []
  if (waiting.length === 0) heard.set(name, (heard.get(name) ?? 0) + 1)
  for (const resolve of waiting) resolve()
  asked.delete(name)
}

const usualSteps = {
  until: ({ until }) => whileWaiting(() => waitFor(until)),
  wait: ({ wait }) => pause(wait),
  raw: ({ raw }) => process.stdout.write(raw),
  stderr: ({ stderr }) => fs.writeSync(2, stderr),
  exit: async ({ exit }) => {
    await pause(50)
    process.exit(exit)
  }
}

export const playerOf = (ownSteps) => {
  const steps = { ...ownSteps, ...usualSteps }
  const play = async (moves) => {
    for (const move of moves) {
      const kind = Object.keys(steps).find((name) => name in move)
      if (kind !== undefined) await steps[kind](move)
    }
  }
  return async (moves = []) => {
    if (moves.length > 0) await whilePlaying(() => play(moves))
  }
}

const rounds = new Map()

export const roundOf = (name, moves) => {
  if (!Array.isArray(moves[0])) return moves
  const round = rounds.get(name) ?? 0
  rounds.set(name, round + 1)
  return moves[Math.min(round, moves.length - 1)]
}

const answers = new Map(Object.entries(script.responses ?? {}))

export const scriptedAnswer = (name) => {
  const scripted = answers.get(name)
  if (!Array.isArray(scripted)) return scripted
  return scripted.length > 1 ? scripted.shift() : scripted[0]
}

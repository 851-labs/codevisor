import { spawn } from "node:child_process"
import * as fs from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"

import {
  describeStart,
  dieIfTold,
  log,
  noteHeard,
  playerOf,
  roundOf,
  script,
  write
} from "./stand-in.mjs"

const args = process.argv.slice(2)
const valueOf = (flag) => args[args.indexOf(flag) + 1]
const has = (flag) => args.includes(flag)

const finish = ({ text = "", stderr = "", status = 0, waits }) => {
  const end = () => {
    fs.writeSync(2, stderr)
    fs.writeSync(1, text)
    process.exit(status)
  }
  if (waits === undefined) end()
  else setTimeout(end, waits)
}

const commands = {
  version: { text: "1.4.0\n" },
  models: {
    text: [
      "Fetching available models...",
      "argon-high    Argon (High)",
      "argon-low     Argon (Low)",
      "argon-medium  Argon (Medium)",
      "flash-fast\tFlash (Fast)",
      "plain         Plain",
      "odd-one       Odd (Very Odd)",
      ""
    ].join("\n")
  },
  usage: {}
}
const asked = () => {
  if (has("--version")) return "version"
  if (args.at(-1) === "models") return "models"
  return has("-p") ? "usage" : undefined
}

const rounds = `${process.env.FAKE_AGENT_LOG}.rounds`
const roundFor = (name) => {
  const seen = fs.existsSync(rounds) ? fs.readFileSync(rounds, "utf8").split("\n") : []
  fs.appendFileSync(rounds, `${name}\n`)
  return seen.filter((line) => line === name).length
}
const answerFor = (name) => {
  const scripted = script[name] ?? commands[name]
  if (!Array.isArray(scripted)) return scripted
  return scripted[Math.min(roundFor(name), scripted.length - 1)]
}

const profile = () => {
  const given = args.findLast((arg) => arg.startsWith("--gemini_dir="))
  return given?.slice("--gemini_dir=".length)
}

const entries = (path) =>
  fs
    .readdirSync(path)
    .filter((name) => !name.endsWith(".mjs"))
    .toSorted()

const describeProfile = () => {
  const root = profile()
  if (root === undefined || !script.showsProfile) return
  const settings = JSON.parse(fs.readFileSync(join(root, "config", "mcp_config.json"), "utf8"))
  settings.mcpServers.codevisor = "ours"
  log({ profile: entries(root), config: entries(join(root, "config")), settings })
}

const useTools = async (messages) => {
  const settings = JSON.parse(fs.readFileSync(join(profile(), "config", "mcp_config.json"), "utf8"))
  const { command, args: words } = settings.mcpServers.codevisor
  const helper = spawn(command, words, { stdio: ["pipe", "pipe", "inherit"] })
  const answers = createInterface({ input: helper.stdout })[Symbol.asyncIterator]()
  for (const { answers: count = 0, ...message } of messages) {
    helper.stdin.write(`${JSON.stringify(message)}\n`)
    for (let answer = 0; answer < count; answer += 1)
      log({ answered: JSON.parse((await answers.next()).value) })
  }
  helper.stdin.end()
}

const slowStart = 300
const conversation = has("--conversation") ? valueOf("--conversation") : "agy-1"
const send = (event, value) => write({ event, ...value })

const play = playerOf({
  step: ({ step }) =>
    send("step_update", { step_update: { conversation_id: conversation, ...step } }),
  event: (event) => write(event),
  result: ({ result }) => send("result", { result }),
  tools: ({ tools }) => useTools(tools)
})

const chat = async () => {
  describeStart([
    "HIDDEN",
    "MINE",
    "SSH_CLIENT",
    "AGY_CLI_DISABLE_AUTO_UPDATE",
    "CODEVISOR_AGY_GEMINI_DIR"
  ])
  describeProfile()
  dieIfTold()
  process.on("SIGINT", () => {
    log({ interrupted: true })
    noteHeard("interrupt")
  })
  createInterface({ input: process.stdin }).on("line", (line) => {
    const said = JSON.parse(line)
    log({ said })
    const text = said.message.content
    const moves = script.turns?.[text] ?? script.turns?.[""] ?? []
    if (process.platform === "win32" && Array.isArray(moves[0])) {
      void play(moves[Math.min(roundFor("turn:" + JSON.stringify(text)), moves.length - 1)])
    } else void play(roundOf(text, moves))
  })
  const starts = script.starts ?? []
  const start = starts[Math.min(roundFor("start"), starts.length - 1)]
  await play([{ wait: slowStart }])
  await play(start ?? [{ event: "init", conversation_id: conversation }])
}

const command = asked()
if (command === undefined) await chat()
else {
  log({ asked: args, mine: process.env.MINE ?? null })
  finish(answerFor(command))
}

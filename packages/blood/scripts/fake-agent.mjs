import { randomUUID } from "node:crypto"
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { delimiter, dirname, join } from "node:path"
import { setTimeout } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"

import {
  completedItem,
  done,
  models,
  notify,
  skills,
  startedItem
} from "../../../apps/server-conformance/runner/codex-scripts.mjs"

const standIn = (name) =>
  fileURLToPath(new URL(`../../../apps/server-conformance/runner/${name}.mjs`, import.meta.url))
const fakeCodex = standIn("fake-codex")
const fakeGoose = standIn("fake-acp")
const firstWords = "I’ll look at how the search works first."
const answer = `Yes. Search looks at the emoji **without its tone**, so \`wave\` finds 👋 and all of its variants.

1. The name is matched first, then the keywords.
2. The tone you chose is put on afterwards.

\`\`\`ts
const found = search("wave").map((emoji) => withTone(emoji, tone))
\`\`\`

Nothing has to change for the variants.`

const streamed = (id, phase, text) => [
  startedItem({ type: "agentMessage", id, phase }),
  ...text
    .split(/(?<=\s)/)
    .flatMap((delta) => [
      notify("item/agentMessage/delta", { itemId: id, delta }),
      { wait: 30 }
    ]),
  completedItem({ type: "agentMessage", id, phase, text })
]
const command = { type: "commandExecution", id: "$turn-search", command: "rg withTone src" }
const turnWithCommand = (commandMs) => [
  startedItem({ type: "reasoning", id: "$turn-thought" }),
  { wait: 700 },
  ...streamed("$turn-first", "commentary", firstWords),
  startedItem(command),
  { wait: commandMs },
  completedItem({ ...command, status: "completed", exitCode: 0, aggregatedOutput: "src/tones.ts" }),
  ...streamed("$turn-last", "final_answer", answer),
  done()
]
const limitResetMs = 2 * 60 * 60 * 1000
const inSeconds = (ms) => Math.floor((Date.now() + ms) / 1000)
const someUsed = {
  rateLimits: {
    primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: inSeconds(limitResetMs) },
    secondary: {
      usedPercent: 18,
      windowDurationMins: 7 * 24 * 60,
      resetsAt: inSeconds(4 * 24 * 60 * 60 * 1000)
    }
  }
}
const usedUp = {
  rateLimits: {
    primary: {
      usedPercent: 100,
      windowDurationMins: 300,
      resetsAt: inSeconds(limitResetMs)
    }
  }
}
const turnAtLimit = [
  ...streamed("$turn-first", "commentary", firstWords),
  notify("account/rateLimits/updated", usedUp),
  done({
    status: "failed",
    error: { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded" }
  })
]
const question = {
  ask: "item/tool/requestUserInput",
  params: {
    threadId: "$thread",
    turnId: "$turn",
    itemId: "$turn-question",
    questions: [
      {
        id: "tone",
        header: "Tone",
        question: "Which tone should new emoji have?",
        isOther: true,
        options: [
          { label: "The last one used", description: "Remembered on this computer" },
          { label: "None", description: "The yellow one" }
        ]
      },
      { id: "why", header: "Reason", question: "Why that one?" }
    ]
  }
}
const turnWithQuestion = (...before) => [
  ...streamed("$turn-first", "commentary", firstWords),
  ...before,
  question,
  ...streamed("$turn-last", "final_answer", answer),
  done()
]
const mcpCall = (id, tool, args, result, status = "completed") => {
  const item = { type: "mcpToolCall", id, server: "codevisor", tool, arguments: args }
  const text = typeof result === "string" ? result : JSON.stringify(result)
  return [
    startedItem(item),
    { wait: 1500 },
    completedItem({ ...item, status, result: { content: [{ type: "text", text }] } })
  ]
}
const turnWithTools = [
  ...streamed("$turn-first", "commentary", firstWords),
  ...mcpCall("$turn-skill", "skills", { name: "browser-use" }, "# Use the browser"),
  ...mcpCall(
    "$turn-page",
    "execute",
    { description: "Look at the emoji page", code: "…" },
    { result: { title: "Emoji", tones: [1, 2, 3], empty: null }, logs: [] }
  ),
  ...mcpCall(
    "$turn-tab",
    "execute",
    { description: "Press the wave", code: "…" },
    "Error: no such tab\n    at press (page.js:3)",
    "failed"
  ),
  ...streamed("$turn-last", "final_answer", answer),
  done()
]
const waveImage =
  "iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAcUlEQVR42u3XwQ3AIAwDQI/DTJ2pgzEEu5RvBQ+gQHBUSx7gPlFsXHeiCgT6IeiJ4Z1joMJRxw7UpMywsFXzwYTdmlETDDRDJregSU2/SaAloCWaTpNAApmAdPYeQXquHvsQY2Nk7NSMq4N0l2lKH0oG4NjhJBSedHwAAAAASUVORK5CYII="
const image = { type: "imageGeneration", id: "$turn-image" }
const turnWithImage = (end) => [
  ...streamed("$turn-first", "commentary", "I’ll draw it."),
  startedItem(image),
  { wait: 6000 },
  completedItem({ ...image, ...end }),
  ...streamed("$turn-last", "final_answer", "That is how it waves."),
  done()
]
const compaction = { type: "contextCompaction", id: "$turn-compaction" }
const turnWithCompaction = [
  startedItem(compaction),
  { wait: 4000 },
  completedItem(compaction),
  ...streamed("$turn-last", "final_answer", answer),
  done()
]
const efforts = ["low", "medium", "xhigh", "persistent"].map((reasoningEffort) => ({
  reasoningEffort
}))
const account = { type: "chatgpt", email: "someone@example.com", planType: "plus" }
const script = {
  uniqueIds: true,
  models: models.map((model, i) => (i ? model : { ...model, supportedReasoningEfforts: efforts })),
  skills,
  turns: {
    "": turnWithCommand(1500),
    "Take your time": turnWithCommand(30_000),
    "Reach the limit": turnAtLimit,
    "Use your tools": turnWithTools,
    "Draw a picture": turnWithImage({ status: "completed", result: waveImage }),
    "Draw a broken picture": turnWithImage({ status: "failed" }),
    "Make room": turnWithCompaction,
    "Ask me something": turnWithQuestion(),
    "Ask me later": turnWithQuestion({ wait: 12_000 })
  },
  title: [],
  responses: {
    "account/read": { result: { account, requiresOpenaiAuth: true } },
    "account/rateLimits/read": { result: someUsed },
    "thread/compact/start": {
      after: [
        notify("turn/started", { turn: { id: "compacting" } }),
        startedItem(compaction),
        { wait: 1500 },
        completedItem(compaction),
        done({ id: "compacting" })
      ]
    },
    "turn/interrupt": { after: [done({ status: "interrupted" })] }
  }
}

const writeProgram = (path, line) => {
  writeFileSync(path, `#!/bin/sh\n${line}\n`)
  chmodSync(path, 0o755)
}

const unixEnvironment = ({ home, bin }) => {
  const shell = join(bin, "shell")
  writeProgram(join(bin, "codex"), `exec "${process.execPath}" "${fakeCodex}" "$@"`)
  const inTerminalTab = "if [ -t 0 ]; then exec /bin/sh -i; fi"
  const withoutProfile = 'for command; do :; done\nexec /bin/sh -c "$command"'
  writeProgram(shell, `${inTerminalTab}\n${withoutProfile}`)
  const node = join(bin, "node")
  rmSync(node, { force: true })
  symlinkSync(process.execPath, node)
  return {
    CODEVISOR_DEV_EXACT_PATH: "1",
    HOME: home,
    PATH: [bin, "/usr/bin", "/bin"].join(delimiter),
    SHELL: shell
  }
}

const windowsFolders = () => {
  const system = process.env.SYSTEMROOT.toLowerCase()
  return process.env.PATH.split(delimiter).filter(
    (folder) => folder.toLowerCase().startsWith(system) || existsSync(join(folder, "git.exe"))
  )
}

const windowsEnvironment = ({ home, bin }) => {
  writeFileSync(join(bin, "codex.cmd"), '@node "%~dp0\\codex.mjs" %*\r\n')
  writeFileSync(join(bin, "codex.mjs"), `import ${JSON.stringify(pathToFileURL(fakeCodex).href)}\n`)
  return {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    PATH: [bin, dirname(process.execPath), ...windowsFolders()].join(delimiter)
  }
}

const systemEnvironment = process.platform === "win32" ? windowsEnvironment : unixEnvironment
const noRealAccounts = { CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: undefined }

const addInstaller = (folder, bin) => {
  const agents = join(folder, "agents")
  mkdirSync(agents, { recursive: true })
  for (const name of ["codex", "goose"]) {
    if (existsSync(join(bin, name))) copyFileSync(join(bin, name), join(agents, name))
  }
  const install = `echo "Fetching an agent that isn't real"
case "$(cat "${folder}/installer" 2>/dev/null)" in
  slow) sleep 30 ;;
  fails) sleep 2; echo "Error: the download was cut off" >&2; exit 1 ;;
  *) sleep 3 ;;
esac
cp "${agents}/"* "${bin}/"`
  for (const name of ["brew", "npm"]) writeProgram(join(bin, name), install)
  writeProgram(join(bin, "curl"), `echo 'exec "${join(bin, "brew")}"'`)
}

export const fakeAgentEnvironment = (folder, hasSecond = false) => {
  const places = Object.fromEntries(
    ["home", "bin", "data", "project"].map((name) => [name, join(folder, name)])
  )
  for (const place of Object.values(places)) mkdirSync(place, { recursive: true })
  writeFileSync(join(folder, "script.json"), JSON.stringify(script))
  rmSync(join(places.bin, "goose"), { force: true })
  rmSync(join(places.bin, "goose.cmd"), { force: true })
  if (hasSecond) addGoose(folder, places.bin)
  if (process.platform !== "win32") addInstaller(folder, places.bin)
  return {
    ...noRealAccounts,
    ...systemEnvironment(places),
    CODEVISOR_DEV_DATA_DIR: places.data,
    FAKE_AGENT_SCRIPT: join(folder, "script.json"),
    FAKE_AGENT_LOG: join(folder, "log.jsonl")
  }
}

const option = (id, name, category, currentValue, options) => ({
  type: "select",
  id,
  name,
  category,
  currentValue,
  options: options.map(([value, title]) => ({ value, name: title }))
})
const gooseOptions = (model, thinking) => [
  option("model", "Model", "model", model, [
    ["gander-large", "Gander Large"],
    ["gander-small", "Gander Small"]
  ]),
  option("thinking", "Thinking", "thought_level", thinking, [
    ["brief", "Brief"],
    ["thorough", "Thorough"]
  ])
]
const words = (text) => ({
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } }
})
const gooseScript = {
  help: "goose 1.9.0",
  session: { configOptions: gooseOptions("gander-large", "brief") },
  turns: { "": [{ wait: 700 }, words("Honk. The tone is put on afterwards."), { stop: "end_turn" }] },
  responses: {
    "session/set_config_option": [
      { result: { configOptions: gooseOptions("gander-small", "brief") } },
      { error: { code: -32602, message: "Gander Large needs a larger plan" } }
    ]
  }
}

const addGoose = (folder, bin) => {
  const path = join(folder, "goose.json")
  writeFileSync(path, JSON.stringify(gooseScript))
  if (process.platform !== "win32") {
    writeProgram(
      join(bin, "goose"),
      `if [ "$1" = update ]; then exec "${join(bin, "brew")}"; fi
FAKE_AGENT_SCRIPT="${path}" exec "${process.execPath}" "${fakeGoose}" "$@"`
    )
    return
  }
  writeFileSync(join(bin, "goose.cmd"), '@node "%~dp0\\goose.mjs" %*\r\n')
  const lines = [
    `process.env.FAKE_AGENT_SCRIPT = ${JSON.stringify(path)}`,
    `await import(${JSON.stringify(pathToFileURL(fakeGoose).href)})`
  ]
  writeFileSync(join(bin, "goose.mjs"), `${lines.join("\n")}\n`)
}

const ask = async (url, request) => {
  const answered = await fetch(url, request)
  if (!answered.ok) throw new Error(`${url}: ${await answered.text()}`)
  return answered.json()
}
const post = (url, body) =>
  ask(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  })

const foundAccounts = async (url) => {
  for (let tries = 0; tries < 120; tries += 1) {
    const accounts = await ask(url)
    if (accounts.length > 0) return accounts
    await setTimeout(500)
  }
  throw new Error("The server didn't find the stand-in for Codex.")
}

export const makeChat = async (url, folder) => {
  const accounts = `${url}/v1/harnesses/codex/accounts`
  const known = await foundAccounts(accounts)
  if (known.some(({ email }) => email && email !== account.email)) {
    throw new Error("This server has a real Codex account, so it can't be used for trials.")
  }
  await post(`${accounts}/${known[0].id}/auth/probe`, {})
  const workspaces = await ask(`${url}/v1/workspaces`)
  if (workspaces.length > 0) return
  const rootDirectory = join(folder, "project")
  const project = await post(`${url}/v1/projects`, { folderPath: rootDirectory, name: "emojis" })
  const title = "Find emoji variants"
  await post(`${url}/v1/workspaces`, {
    workspace: {
      id: randomUUID(),
      projectId: project.id,
      name: title,
      hasCustomName: true,
      rootDirectory
    },
    session: { projectId: project.id, harnessId: "codex", title }
  })
}

import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { parseArgs } from "node:util"

import { served } from "./long-chat.mjs"
import { chatsOn, longChatTitle } from "./records.mjs"
import { serveMachine } from "./server.mjs"
import { machines } from "./world.mjs"

const { values: options } = parseArgs({
  options: {
    messages: { type: "string", default: "5000" },
    late: { type: "string", default: "0" },
    fast: { type: "boolean", default: false },
    client: { type: "string", default: "build/client" },
    help: { type: "boolean", default: false }
  }
})

if (options.help) {
  console.log(`Usage: bun scripts/reference/scroll.mjs [--messages 5000] [--late MILLISECONDS] [--fast] [--client PATH]

Scrolls back through a very long chat while its agent writes, without a window, and tells how many messages that reached
and what the frames took. Build the client first: ./b client --samples --headless --bench --script FILE, with "0 settle"
in the file.
--late lets the server take so long for each answer, as one that is far away.
--fast scrolls as fast as it goes, to the first message of 5,000.`)
  process.exit(0)
}

const opening = [
  "0 settle",
  "1.5 settle",
  `1.5 press ${longChatTitle}, working`,
  "3 settle",
  "3.0 move 640 400",
  "3.1 mark back"
]
const flings = options.fast
  ? [3.1, 5.2, 7.3, 9.4, 11.5, 13.6].map((at) => `${at} wheel 0 90000 2.0`)
  : [3.1, 5.3, 7.5, 9.7].map((at) => `${at} wheel 0 30000 2.0`)

const messages = Number(options.messages)
const home = machines.find((machine) =>
  chatsOn({ ...machine, messages }).some((chat) => chat.messages)
)
const folder = await mkdtemp(join(tmpdir(), "codevisor-scroll-"))
const server = serveMachine(
  { ...home, messages, answersAfter: Number(options.late) },
  join(folder, "missing.txt")
)
await writeFile(join(folder, "server-port.json"), JSON.stringify({ port: server.port }))
await writeFile(
  join(folder, "script.txt"),
  [...opening, ...flings, "15.8 mark rest", ""].join("\n")
)

const client = spawn(
  options.client,
  [
    ["--server-data", folder],
    ["--client-data", join(folder, "client")],
    ["--cache", join(folder, "cache")],
    ["--light", "--headless", "--bench"],
    ["--size", "1280x820"],
    ["--script", join(folder, "script.txt")]
  ].flat(),
  { env: { ...process.env, HOME: folder, CODEVISOR_ERROR_REPORTING: "off" } }
)
let said = ""
let complaints = ""
client.stdout.on("data", (chunk) => (said += chunk))
client.stderr.on("data", (chunk) => (complaints += chunk))

let megabytes = 0
const look = setInterval(() => {
  const ps = spawn("ps", ["-o", "rss=", "-p", String(client.pid)])
  ps.stdout.on("data", (kilobytes) => (megabytes = Math.max(megabytes, Number(kilobytes) / 1024)))
}, 500)
await once(client, "exit")
clearInterval(look)
await server.stop(true)
await rm(folder, { recursive: true })

const start = said.indexOf("{")
if (start < 0) throw new Error(`The client gave no report. ${complaints.trim()}`)
const report = JSON.parse(said.slice(start))
const back = report.parts.find(({ name }) => name === "back")
console.log(`messages reached      ${served.messages} of ${messages}, in ${served.pages} pages`)
console.log(`frames                ${back.frames} in ${Math.round(back.ms)} ms`)
console.log(
  `work of a frame, ms   half ${back.cpu_ms.p50}, 99 % ${back.cpu_ms.p99}, longest ${back.cpu_ms.max}`
)
console.log(`frames with too much  ${report.frames_with_too_much_work}`)
console.log(`memory at most, MB    ${Math.round(megabytes)}`)
process.exit(0)

import { spawn } from "node:child_process"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"

const MOST_WAITED_MS = 20_000
const LOOK_MS = 20
const SANDBOX_ADDRESS = "http://127.0.0.1:49361"
const SIGN_IN_MARK = "::codevisor-stage::signIn"

const folder = process.env.STAND_IN_CONTAINERS
const machines = join(folder, "machines")
const images = join(folder, "images")
mkdirSync(machines, { recursive: true })
mkdirSync(images, { recursive: true })

const words = process.argv.slice(2)
appendFileSync(join(folder, "calls"), `${JSON.stringify(words)}\n`)

const place = (name, ending = "json") => join(machines, `${name}.${ending}`)
const read = (name) => JSON.parse(readFileSync(place(name), "utf8"))
const save = (name, machine) => writeFileSync(place(name), JSON.stringify(machine))
const imagePlace = (name) => join(images, encodeURIComponent(name))
const print = (value) => process.stdout.write(`${JSON.stringify(value)}\n`)
const after = (word) => words[words.indexOf(word) + 1]
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const waitForFile = async (paths) => {
  for (let waited = 0; waited < MOST_WAITED_MS; waited += LOOK_MS) {
    const found = paths.find((path) => existsSync(path))
    if (found !== undefined) return found
    await pause(LOOK_MS)
  }
  throw new Error(`Nobody wrote ${paths.join(" or ")}`)
}

const readInput = async () => {
  const parts = []
  for await (const part of process.stdin) parts.push(part)
  return Buffer.concat(parts)
}

const listed = () =>
  readdirSync(machines)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(join(machines, file), "utf8")))

const run = () => {
  const name = after("--name")
  const labels = Object.fromEntries(
    words.flatMap((word, at) => (word === "--label" ? [words[at + 1].split("=")] : []))
  )
  const memoryInBytes = Number.parseInt(after("--memory"), 10) * 1024 ** 3
  const image = words.at(-3)
  save(name, {
    configuration: {
      id: name,
      image,
      labels,
      resources: { memoryInBytes, cpus: Number(after("--cpus")) }
    },
    status: { state: "running" }
  })
}

const bootstrap = async (name, script) => {
  console.log("Installed Codevisor")
  console.log(SIGN_IN_MARK)
  const invite = (await readInput()).toString().trim()
  const machineName = /--name '([^']+)'/.exec(script)?.[1]
  console.log(`Joining with ${invite}`)
  writeFileSync(place(name, "asking"), JSON.stringify({ name, invite, machineName }))
  renameSync(place(name, "asking"), place(name, "asked"))
  const answer = await waitForFile([place(name, "joined"), place(name, "refused")])
  if (answer.endsWith("joined")) return 0
  console.error(readFileSync(answer, "utf8"))
  rmSync(answer)
  return 9
}

const runScript = (name, script) =>
  new Promise((resolve) => {
    const url = existsSync(place(name, "joined"))
      ? readFileSync(place(name, "joined"), "utf8")
      : "http://127.0.0.1:1"
    const shell = process.env.STAND_IN_SHELL ?? "/bin/sh"
    const child = spawn(shell, ["-c", script.replaceAll(SANDBOX_ADDRESS, url)], {
      stdio: "inherit"
    })
    child.on("close", (code) => resolve(code ?? 1))
  })

const exec = async () => {
  const [name, program, , script] = words.slice(words[1] === "--interactive" ? 2 : 1)
  if (!existsSync(place(name)) || read(name).status.state !== "running")
    throw new Error(`${name} isn't running`)
  if (program === "true") return 0
  if (script.includes(SIGN_IN_MARK)) return bootstrap(name, script)
  if (script.includes('bin/codevisor" start')) {
    writeFileSync(place(name, "started"), script)
    return 0
  }
  if (script.includes("apt-get")) return 0
  return runScript(name, script)
}

const remove = (name) => {
  for (const ending of ["json", "asked", "joined", "started"])
    rmSync(place(name, ending), { force: true })
}

const commands = {
  "--version": () => console.log("container CLI version 1.3.1 (build: release, commit: stand-in)"),
  "system status": () => print({ status: "running" }),
  list: () => print(listed()),
  "image list": () =>
    print(
      readdirSync(images).map((file) => ({ configuration: { name: decodeURIComponent(file) } }))
    ),
  "image pull": () => writeFileSync(imagePlace(words.at(-1)), ""),
  "image delete": () => rmSync(imagePlace(words.at(-1)), { force: true }),
  build: () => {
    console.log("#1 building")
    writeFileSync(imagePlace(after("-t")), readFileSync(after("-f")))
  },
  "builder delete": () => undefined,
  run,
  exec,
  start: () => save(words[1], { ...read(words[1]), status: { state: "running" } }),
  delete: () => remove(words.at(-1))
}

const command = commands[`${words[0]} ${words[1]}`] ?? commands[words[0]]
try {
  if (command === undefined) throw new Error(`unknown command ${words.join(" ")}`)
  const code = await command()
  if (typeof code === "number") process.exitCode = code
} catch (cause) {
  console.error(String(cause))
  process.exitCode = 1
}

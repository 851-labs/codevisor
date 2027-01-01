import { spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { expect, it, onTestFinished, vi } from "vitest"

import { interruptible, models } from "../runner/codex-scripts.mjs"
import {
  calling,
  environmentOf,
  greeting,
  makeSandbox,
  PATIENCE,
  listening,
  runSandbox,
  speaking,
  turnsEnded,
  writeScript
} from "./stand-in-sandbox.js"

const OLD = "1.0.0"
const NEW = "1.1.0-alpha.43"

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout
    return !state.trim().startsWith("Z")
  } catch {
    return false
  }
}

const updatableSandbox = async (codex: object = greeting()) => {
  const sandbox = await makeSandbox({ codex })
  const { base, home, data, cloud, deviceId } = sandbox
  const root = join(home, ".codevisor")
  const bin = join(base, "bin")
  writeScript(join(bin, "flock"), `echo "$$" >> "${base}/pids"\nshift 4\nexec "$@"`)
  const install = (name: string, build: object, launcher: string) => {
    mkdirSync(join(root, name, "bin"), { recursive: true })
    writeFileSync(join(root, name, "RUNNER_UPDATE"), "1\n")
    writeFileSync(join(root, name, "BUILD.json"), JSON.stringify(build))
    writeScript(join(root, name, "bin/codevisor-runner"), launcher)
  }
  const program = `exec "${process.env["CODEVISOR_BLOOD_SERVER"]}" sandbox "$@"`
  install("runner", { version: OLD }, program)
  writeFileSync(join(root, "runner/VERSION"), `${OLD}\n`)
  const stage = (launcher = program) => {
    install("runner.next", { version: "1.1.0", buildNumber: 43 }, launcher)
    return join(root, "runner.next")
  }

  const pids = (): ReadonlyArray<number> =>
    existsSync(join(base, "pids"))
      ? readFileSync(join(base, "pids"), "utf8").trim().split("\n").map(Number)
      : []
  const stopLaunched = async (): Promise<void> => {
    for (const pid of pids()) if (isAlive(pid)) process.kill(pid, "SIGTERM")
    await vi.waitFor(() => expect(pids().some(isAlive)).toBe(false), PATIENCE)
  }
  onTestFinished(stopLaunched)

  const old = spawn(join(root, "runner/bin/codevisor-runner"), ["--data-dir", data], {
    env: environmentOf(base, home, bin),
    cwd: base,
    stdio: ["ignore", "pipe", "pipe"]
  })
  const first = await listening(old)
  onTestFinished(() => first.stop("SIGKILL"))
  await cloud.waitForLine(deviceId)
  const activate = (place: string, version = NEW, device = deviceId) =>
    runSandbox(base, ["--data-dir", data, "--activate-update", place, device, "active", version])
  const latest = () => {
    const url = [
      ...readFileSync(join(data, "runner.log"), "utf8").matchAll(/listening at (http:\/\/\S+)\n/g)
    ].at(-1)?.[1]
    return calling(() => url ?? "")
  }
  const versionIn = (name: string): string =>
    readFileSync(join(root, name, "VERSION"), "utf8").trim()
  return {
    ...sandbox,
    ...speaking(sandbox),
    root,
    stage,
    first,
    old,
    activate,
    latest,
    versionIn,
    exists: (name: string) => existsSync(join(root, name))
  }
}

it("hands a sandbox over to the next version and keeps the last one", async () => {
  const machine = await updatableSandbox()
  const chat = machine.chats.newChat()
  await machine.send(chat, chat.start)
  await machine.prompt(chat, "hello")
  await turnsEnded(chat)

  expect(await machine.activate(machine.stage())).toEqual({ code: 0, output: "" })
  expect(machine.old.exitCode).toBe(0)
  expect([machine.versionIn("runner"), machine.versionIn("runner.previous")]).toEqual([NEW, OLD])
  expect([machine.exists("runner.pending"), machine.exists("runner.next")]).toEqual([false, false])
  expect((await machine.latest().get("/v1/info")).body).toMatchObject({
    version: NEW,
    id: machine.deviceId
  })

  await machine.prompt(chat, "hello")
  await turnsEnded(chat, 2)
})

it("goes back to the running version when the next one doesn't start", async () => {
  const machine = await updatableSandbox()

  const failed = await machine.activate(machine.stage("echo broken; exit 3"))
  expect(failed).toEqual({ code: 1, output: "The updated runner failed to connect\n" })
  expect(machine.versionIn("runner")).toBe(OLD)
  expect([machine.exists("runner.pending"), machine.exists("runner.next")]).toEqual([false, true])
  await vi.waitFor(
    async () =>
      expect((await machine.latest().get("/v1/info")).body).toMatchObject({ version: OLD }),
    PATIENCE
  )
})

it("refuses updates that aren't meant for it and leaves everything running", async () => {
  const machine = await updatableSandbox()
  const place = machine.stage()

  expect((await machine.activate(place, "1.1.0-alpha.44")).output).toBe(
    "The runner archive does not match the requested release\n"
  )
  expect((await machine.activate(place, NEW, randomUUID())).output).toBe("Sandbox changed\n")
  mkdirSync(join(machine.root, "runner.pending"))
  expect((await machine.activate(place)).output).toBe("A previous update needs recovery\n")
  expect(machine.versionIn("runner")).toBe(OLD)
  expect((await calling(() => machine.first.url).get("/v1/health")).status).toBe(200)
})

const low = { model: "gpt-a", effort: "low", serviceTier: "default" }
const fast = { model: "gpt-a", effort: "medium", serviceTier: "priority" }
const remaining = models.filter(({ model }) => model !== "gpt-a")
const withoutLow = models.map((model) =>
  model.model === "gpt-a"
    ? { ...model, supportedReasoningEfforts: [{ reasoningEffort: "medium" }] }
    : model
)

it.each([
  { name: "Low", picks: { effort: "low" }, before: low, after: low, offered: models },
  { name: "Fast", picks: { speed: "fast" }, before: fast, after: fast, offered: models },
  {
    name: "removed effort",
    picks: { effort: "low" },
    before: low,
    after: { ...low, effort: "medium" },
    offered: withoutLow
  },
  {
    name: "removed model",
    picks: { effort: "low" },
    before: low,
    after: { model: "gpt-b", effort: "high", serviceTier: undefined },
    offered: remaining
  }
])(
  "carries a running turn across an update with $name",
  async ({ picks, before, after, offered }) => {
    const script = {
      ...greeting(),
      model: "gpt-b",
      turns: { ...greeting().turns, ...interruptible.turns }
    }
    const machine = await updatableSandbox(script)
    const chat = machine.chats.newChat({ configSelections: { ...picks, model: "gpt-a" } })
    chat.modeId = "agent"
    await machine.send(chat, chat.start)
    await machine.prompt(chat, "long")
    await vi.waitFor(
      () => expect(machine.logOf("codex").some(({ method }) => method === "turn/start")).toBe(true),
      PATIENCE
    )

    writeFileSync(join(machine.base, "codex.json"), JSON.stringify({ ...script, models: offered }))
    const answered = await machine.activate(machine.stage())
    expect(answered).toEqual({ code: 0, output: "" })
    await turnsEnded(chat)
    const asked = machine
      .logOf("codex")
      .flatMap(({ method, params }) => (method === "turn/start" ? [params] : []))
    expect(asked.map(({ input }) => input)).toEqual([
      [expect.objectContaining({ text: "long" })],
      []
    ])
    expect(
      asked.map(({ model, effort, serviceTier }) => ({ model, effort, serviceTier }))
    ).toStrictEqual([before, after])
    const turns = chat.events.flatMap(({ payload }) =>
      payload["turnState"] === undefined
        ? []
        : [[payload["turnId"], payload["turnState"], payload["stopReason"]]]
    )
    expect(turns).toEqual([
      ["turn-1", "started", undefined],
      ["turn-1", "ended", "end_turn"]
    ])
  }
)

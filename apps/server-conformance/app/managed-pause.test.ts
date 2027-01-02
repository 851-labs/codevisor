import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { expect, it, vi } from "vitest"

import { done } from "../runner/codex-scripts.mjs"
import { shaped } from "./reading.js"
import { greeting, PATIENCE, startSandbox, turnsEnded } from "./stand-in-sandbox.js"

interface WorkFile {
  readonly machineStartedAt: number
  readonly commands: Readonly<Record<string, ReadonlyArray<string>>>
}

it.runIf(process.platform === "linux")(
  "tells each chat what a pause of the sandbox ended, and the others once with their next message",
  async () => {
    const sandbox = await startSandbox({ codex: greeting({ "": [done()] }) })
    const [building, resting] = [sandbox.chats.newChat(), sandbox.chats.newChat()]
    for (const chat of [building, resting]) await sandbox.send(chat, chat.start)
    await sandbox.prompt(resting, "hello")
    await turnsEnded(resting)
    const path = join(sandbox.data, "background-work.json")
    const saved = () => shaped<WorkFile>(JSON.parse(readFileSync(path, "utf8")))
    const begin = async () => {
      await sandbox.start()
      await sandbox.cloud.waitForLine(sandbox.deviceId)
    }

    await sandbox.machine.stop()
    writeFileSync(
      path,
      JSON.stringify({
        ...saved(),
        machineStartedAt: saved().machineStartedAt - 60_000,
        commands: { [building.id]: ["Build the app: `make -j8 app`"] }
      })
    )
    await begin()

    const told = () => building.asked.filter(({ action }) => action === "prompt")
    await vi.waitFor(() => expect(told()).toHaveLength(1), PATIENCE)
    expect(told()[0]).toMatchObject({ query: "?event=1", body: { delivery: "steer" } })
    expect(shaped<{ text: string }>(told()[0]?.body).text).toMatch(
      /paused from 20\S+Z to 20\S+Z\.[^]*ended these background commands:\n- Build the app: `make -j8 app`\n/
    )
    await sandbox.prompt(resting, "how far are you?")
    await turnsEnded(resting, 2)
    await sandbox.prompt(resting, "and now?")
    await turnsEnded(resting, 3)

    const heard = sandbox
      .logOf("codex")
      .filter(({ method, params }) => method === "turn/start" && params.threadId !== "title-thread")
      .map(
        ({ params }) => params.input.find((part: { type: string }) => part.type === "text")?.text
      )
    expect(heard.slice(-3)).toEqual([
      "hello",
      expect.stringMatching(/was paused from[^]*detached[^]*\n\nhow far are you\?$/),
      "and now?"
    ])
    expect(resting.asked.filter(({ action }) => action === "prompt")).toHaveLength(0)
  }
)

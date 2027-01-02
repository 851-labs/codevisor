import { readFileSync } from "node:fs"
import { join } from "node:path"

import { expect, onTestFinished, test } from "vitest"

import { codevisor, homeWithTmp } from "./command-line.js"
import { parsed } from "./reading.js"
import { freePort } from "./served.js"

const personWith = (port?: string) => {
  const home = homeWithTmp()
  const say = (...words: string[]) => codevisor(words, { home })
  onTestFinished(async () => void (await say("stop")))
  const own = () =>
    parsed<{ port: number; pid: number }>(
      readFileSync(join(home, ".codevisor/data/server-port.json"), "utf8")
    )
  const start = () => say("start", ...(port === undefined ? [] : ["--port", port]))
  return { say, own, start }
}

test("each of two people on one computer has a server of their own", async () => {
  const [ann, ben] = [personWith(String(await freePort())), personWith(String(await freePort()))]

  await ann.start()
  expect((await ben.say("status")).out).toContain("Codevisor isn't running for you")
  for (const words of [["stop"], ["token"], ["update"], ["auth", "status"], ["flags", "list"]]) {
    await ben.say(...words, "--port", String(ann.own().port))
  }
  expect((await ann.say("status")).out).toContain(`is running on port ${ann.own().port}`)

  expect(await ben.start()).toMatchObject({ code: 0 })
  expect(ben.own().port).not.toBe(ann.own().port)
  const [annToken, benToken] = [await ann.say("token"), await ben.say("token")]
  expect(annToken.out).not.toBe(benToken.out)

  const annPid = ann.own().pid
  expect(await ben.say("restart")).toMatchObject({ code: 0 })
  expect(await ben.say("restart", "--when-paused")).toMatchObject({ code: 0 })
  expect((await ben.say("stop")).out).toBe("Codevisor server stopped\n")
  expect(ann.own().pid).toBe(annPid)
  expect((await ann.say("status")).code).toBe(0)
})

test("a folder whose server ended doesn't lead to what has its port now", async () => {
  const port = String(await freePort())
  const [ann, ben] = [personWith(port), personWith(port)]
  await ann.start()
  await ann.say("stop")
  await ben.start()

  expect((await ann.say("status")).out).toContain("Codevisor isn't running for you")
  expect((await ann.say("stop")).out).toBe("Codevisor isn't running for you\n")
  expect((await ben.say("status")).code).toBe(0)
})

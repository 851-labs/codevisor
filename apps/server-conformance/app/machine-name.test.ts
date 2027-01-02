import { hostname } from "node:os"

import { expect, it } from "vitest"

import { shaped } from "./reading.js"
import { freePort, homeWithTmp, ready, serve } from "./served.js"

interface Machines {
  readonly machines: ReadonlyArray<{ readonly name: string }>
}

const namesOf = async (flags: ReadonlyArray<string>) => {
  const home = homeWithTmp()
  const url = await ready(
    home,
    serve(home, ["--preferred-port", String(await freePort()), ...flags])
  )
  const read = async (path: string): Promise<unknown> => (await fetch(`${url}${path}`)).json()
  const { machines } = shaped<Machines>(await read("/v1/machines"))
  const { name } = shaped<{ readonly name: string }>(await read("/v1/info"))
  return { machines: machines.map((machine) => machine.name), server: name }
}

it("goes by the computer's name among the person's machines, unless it was given one", async () => {
  expect(await namesOf([])).toEqual({ machines: [hostname()], server: "Local Codevisor" })
  expect(await namesOf(["--name", "Studio"])).toEqual({ machines: ["Studio"], server: "Studio" })
})

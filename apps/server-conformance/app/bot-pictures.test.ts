import { decodeBot, postBot } from "@codevisor/server/src/routes/bot-test-support.js"
import { expect, test } from "vitest"

import { startMachine } from "./tool-machine.js"

const MASCOT = { color: "sunny", hat: "beanie", hatColor: "red" }

const picture = async (url: string) => Buffer.from(await (await fetch(url)).arrayBuffer())

test("lets an agent see a bot's new look before saving it", async () => {
  const machine = await startMachine({})
  const { id: chat } = await machine.newChat("Stylist")
  const { body } = await postBot(machine, {
    projectIds: [],
    mascot: MASCOT
  })
  const { id } = decodeBot(body)

  const tools = await machine.toolsOf(chat)
  const seen = await tools.execute(
    `async () => bots.mascot_preview({ botId: ${JSON.stringify(id)}, mascot: { eyewear: "specs" }, framing: "figure" })`
  )
  const drawn = await picture(
    `${machine.server.url}/v1/bot-mascots/image?color=sunny&hat=beanie&hatColor=red&eyewear=specs&framing=figure`
  )

  expect(seen.content.find(({ type }) => type === "image")).toMatchObject({
    mimeType: "image/png",
    data: drawn.toString("base64")
  })
  expect(await machine.get(`/v1/bots/${id}`)).toMatchObject({ mascot: { eyewear: "none" } })
})

test("refuses a look that a bot can't have and says why", async () => {
  const machine = await startMachine({})
  const { id: chat } = await machine.newChat("Stylist")
  const { body } = await postBot(machine, { projectIds: [], mascot: MASCOT })
  const { id } = decodeBot(body)
  const tools = await machine.toolsOf(chat)
  const reasonAgainst = async (mascot: Record<string, string>) => {
    const change = JSON.stringify({ botId: id, mascot })
    const { result } = await tools.result(
      `async () => bots.update(${change}).then(() => "saved", (error) => error.message)`
    )
    return result
  }

  expect(await reasonAgainst({ colour: "sky" })).toContain("colour")
  expect(await reasonAgainst({ hat: "made-up" })).toContain("made-up")
  expect(await reasonAgainst({ hat: "crown", hatColor: "red" })).toMatch(/crown.*red/)
  expect(await machine.get(`/v1/bots/${id}`)).toMatchObject({ mascot: MASCOT })

  expect(await reasonAgainst({ hat: "wizard", hatColor: "navy" })).toBe("saved")
  expect(await machine.get(`/v1/bots/${id}`)).toMatchObject({
    mascot: { hat: "wizard", hatColor: "navy" }
  })
})

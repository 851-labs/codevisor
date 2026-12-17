import { BotMascotOptions, decode } from "@codevisor/api"
import { Client } from "@modelcontextprotocol/client"
import sharp from "sharp"
import { describe, expect, it, onTestFinished } from "vitest"

import { jsonRequest } from "../test-support.js"
import { createBot, decodeBot, setUp, type Running } from "./bot-test-support.js"
import { gatewayTransport } from "./gateway-test-support.js"

const mascotOptions = async (running: Running) =>
  decode(BotMascotOptions)((await jsonRequest(running.server, "/v1/bot-mascots")).body)

const patchBot = (running: Running, id: string, body: Record<string, unknown>) =>
  jsonRequest(running.server, `/v1/bots/${id}`, { body: JSON.stringify(body), method: "PATCH" })

describe("bot mascot routes", () => {
  it("gives each new bot the next color unless one is chosen, and saves edits", async () => {
    const running = await setUp()
    await running.addProject("api-project", "api")
    const chosen = {
      color: "sky",
      hat: "beanie",
      hatColor: "red",
      eyewear: "goggles",
      eyewearColor: "auto"
    }

    const options = await mascotOptions(running)
    const first = decodeBot((await createBot(running, { projectIds: ["api-project"] })).body)
    const second = decodeBot(
      (await createBot(running, { name: "Second", projectIds: ["api-project"], mascot: chosen }))
        .body
    )

    expect(options.hats[0]).toEqual({ id: "none", title: "None" })
    expect(options.hats.find((hat) => hat.id === "crown")).toEqual({ id: "crown", title: "Crown" })
    expect(options.hats.find((hat) => hat.id === "beanie")).toMatchObject({
      hasAuto: true,
      swatches: expect.arrayContaining([{ id: "red", title: "Red", hex: "#E5484D" }])
    })
    expect(options.colors.find((color) => color.id === "sunny")?.accent).toBe("#4F7BFF")
    expect(options.eyewear.map((item) => item.id)).toContain("monocle")
    expect(options.nextBotMascot).toEqual({
      color: "sunny",
      hat: "none",
      hatColor: "auto",
      eyewear: "none",
      eyewearColor: "auto"
    })
    expect(first.mascot).toEqual(options.nextBotMascot)
    expect(second.mascot).toEqual(chosen)
    expect((await mascotOptions(running)).nextBotMascot.color).toBe("lilac")
    const edited = await patchBot(running, first.id, { mascot: chosen })
    expect(decodeBot(edited.body).mascot).toEqual(chosen)
    expect(decodeBot((await patchBot(running, first.id, { name: "Renamed" })).body).mascot).toEqual(
      chosen
    )
  })

  it("lets an agent preview a partial edit as a PNG without changing the bot until it saves", async () => {
    const running = await setUp()
    const mascot = { hat: "beanie", hatColor: "red" }
    const bot = decodeBot((await createBot(running, { projectIds: [], mascot })).body)
    expect(bot.mascot).toMatchObject({ ...mascot, color: "sunny", eyewear: "none" })

    const client = new Client({ name: "mascot-test", version: "1" })
    const gateway = await running.services.mcp.issueGateway(bot.sessionId, bot.projectId)
    await client.connect(gatewayTransport(gateway))
    onTestFinished(() => client.close())

    const result = await client.callTool({
      name: "execute",
      arguments: {
        description: "Try glasses on the bot",
        code: `async () => {
          const botId = ${JSON.stringify(bot.id)}
          const { eyewear } = await bots.mascot_options()
          const specs = eyewear.find(item => item.id === "specs")
          return bots.mascot_preview({ botId, mascot: { eyewear: specs.id }, framing: "figure" })
        }`
      }
    })
    const expected = await fetch(
      `${running.server.url}/v1/bot-mascots/image?color=sunny&hat=beanie&hatColor=red&eyewear=specs&framing=figure`
    )
    expect(result.content.find((block) => block.type === "image")).toMatchObject({
      mimeType: "image/png",
      data: Buffer.from(await expected.arrayBuffer()).toString("base64")
    })
    const saved = await jsonRequest(running.server, `/v1/bots/${bot.id}`)
    expect(decodeBot(saved.body).mascot).toEqual(bot.mascot)

    const edited = await patchBot(running, bot.id, { mascot: { eyewear: "specs" } })
    expect(decodeBot(edited.body).mascot).toEqual({ ...bot.mascot, eyewear: "specs" })
    const removed = await patchBot(running, bot.id, { mascot: { hat: "none" } })
    expect(decodeBot(removed.body).mascot).toMatchObject({
      hat: "none",
      hatColor: "auto",
      eyewear: "specs"
    })
  })

  it("stores a look with items and colors it doesn't know, for newer apps", async () => {
    const running = await setUp()
    await running.addProject("api-project", "api")
    const newer = {
      color: "grapefruit",
      hat: "fez",
      hatColor: "plaid",
      eyewear: "visor",
      eyewearColor: "auto"
    }
    const bot = decodeBot((await createBot(running, { projectIds: ["api-project"] })).body)

    const created = await createBot(running, { projectIds: ["api-project"], mascot: newer })
    const edited = await patchBot(running, bot.id, { mascot: newer })

    expect(decodeBot(created.body).mascot).toEqual(newer)
    expect(decodeBot(edited.body).mascot).toEqual(newer)
  })

  it("draws a mascot as a square PNG", async () => {
    const running = await setUp()

    const image = await fetch(
      `${running.server.url}/v1/bot-mascots/image?color=mint&hat=beanie&eyewear=specs`
    )
    const unknown = await fetch(`${running.server.url}/v1/bot-mascots/image?color=mint&hat=fez`)

    expect(image.headers.get("content-type")).toBe("image/png")
    expect(await sharp(Buffer.from(await image.arrayBuffer())).metadata()).toMatchObject({
      format: "png",
      width: 384,
      height: 384
    })
    expect(unknown.headers.get("content-type")).toBe("image/png")
  })

  it("draws a mascot's idle loop as an animated WebP and refuses an unknown loop", async () => {
    const running = await setUp()
    const query = "color=mint&hat=wizard&eyewear=goggles"

    const idle = await fetch(`${running.server.url}/v1/bot-mascots/animation?${query}&loop=idle`)
    const unknown = await fetch(
      `${running.server.url}/v1/bot-mascots/animation?${query}&loop=dance`
    )

    expect(idle.headers.get("content-type")).toBe("image/webp")
    expect(await sharp(Buffer.from(await idle.arrayBuffer())).metadata()).toMatchObject({
      format: "webp",
      pages: 120,
      loop: 0
    })
    expect(unknown.status).toBe(400)
  })

  it("serves the Rive file and a mascot's values for it", async () => {
    const running = await setUp()
    const query = "color=mint&hat=wizard&eyewear=goggles"

    const file = await fetch(`${running.server.url}/v1/bot-mascots/rive`)
    const etag = file.headers.get("etag") ?? ""
    const unchanged = await fetch(`${running.server.url}/v1/bot-mascots/rive`, {
      headers: { "If-None-Match": etag }
    })
    const values = await jsonRequest(running.server, `/v1/bot-mascots/rive-values?${query}`)
    const teal = await jsonRequest(
      running.server,
      `/v1/bot-mascots/rive-values?${query}&hatColor=teal`
    )

    expect(file.headers.get("content-type")).toBe("application/octet-stream")
    expect(file.headers.get("cache-control")).toBe("private, no-cache")
    expect(etag).not.toBe("")
    expect(unchanged.status).toBe(304)
    expect(
      Buffer.from(await file.arrayBuffer())
        .subarray(0, 4)
        .toString()
    ).toBe("RIVE")
    expect(values.body).toMatchObject({
      hat: "wizard",
      "face/eyewear": "goggles",
      body0: expect.any(String)
    })
    expect(teal.body).toMatchObject({ hat: "wizard" })
    expect(teal.body).not.toEqual(values.body)
  })

  it("draws a color it doesn't know as the default color", async () => {
    const running = await setUp()
    const valuesFor = async (color: string) =>
      (await jsonRequest(running.server, `/v1/bot-mascots/rive-values?color=${color}`)).body

    const uncolored = await jsonRequest(running.server, "/v1/bot-mascots/rive-values")

    expect(await valuesFor("plaid")).toEqual(await valuesFor("sunny"))
    expect(uncolored.body).toEqual(await valuesFor("sunny"))
    expect(await valuesFor("grape")).not.toEqual(await valuesFor("sunny"))
  })

  it("draws an item or item color it doesn't know as the fallback", async () => {
    const running = await setUp()
    const valuesFor = async (query: string) =>
      (await jsonRequest(running.server, `/v1/bot-mascots/rive-values?color=mint&${query}`)).body

    expect(await valuesFor("hat=fez&eyewear=visor")).toEqual(await valuesFor("hat=none"))
    expect(await valuesFor("hat=beanie&hatColor=plaid")).toEqual(await valuesFor("hat=beanie"))
    expect(await valuesFor("hat=crown&hatColor=red")).toEqual(await valuesFor("hat=crown"))
  })
})

import type { IncomingMessage, ServerResponse } from "node:http"

import {
  applyBotMascotPatch,
  PreviewBotMascotRequest,
  type BotMascot,
  type BotMascotOptions,
  type BotMascotPatch
} from "@codevisor/api"
import {
  botMascotColorRotation,
  botMascotColors,
  botMascotEyewear,
  botMascotHats,
  defaultBotMascotConfig,
  type BotMascotConfig,
  type ItemOption,
  type SwatchChoice
} from "@codevisor/bot-mascot"

import {
  HttpFailure,
  readSchema,
  run,
  writeJson,
  type CodevisorServerServices
} from "../server-context.js"
import {
  mascotFramings,
  mascotLoops,
  renderMascotLoop,
  renderMascotStill,
  type MascotArt
} from "./bot-mascot-art.js"
import { botMascotChoices, noItem } from "./bot-mascot-choices.js"
import { mascotRiveFile, mascotRiveValues, type RiveFile } from "./bot-mascot-rive.js"

type ArtRenderer = (config: BotMascotConfig, query: URLSearchParams) => Promise<MascotArt>

interface WornItem<Id extends string> {
  readonly id: Id | "none"
  readonly color: SwatchChoice
}

const autoColor = "auto"

export const routeBotMascots = async (
  services: CodevisorServerServices,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL
): Promise<boolean> => {
  if (request.method === "POST" && url.pathname === "/v1/bot-mascots/preview") {
    const { botId, mascot, framing } = await readSchema(request, PreviewBotMascotRequest)
    const look = await previewMascot(services, botId, mascot)
    const art = await renderMascotStill(drawableConfig(look), framing ?? "portrait")
    writeArt(response, art, "no-store")
    return true
  }
  if (request.method !== "GET") return false
  if (url.pathname === "/v1/bot-mascots") {
    writeJson(response, 200, await mascotOptions(services))
    return true
  }
  if (url.pathname === "/v1/bot-mascots/rive") {
    writeRevalidated(request, response, await mascotRiveFile())
    return true
  }
  if (url.pathname === "/v1/bot-mascots/rive-values") {
    writeJson(response, 200, mascotRiveValues(drawableConfig(mascotFromQuery(url.searchParams))))
    return true
  }
  const render = artRenderers[url.pathname]
  if (render === undefined) return false

  writeArt(
    response,
    await render(drawableConfig(mascotFromQuery(url.searchParams)), url.searchParams)
  )
  return true
}

export const newBotMascot = async (
  services: CodevisorServerServices,
  requested: BotMascotPatch | undefined
): Promise<BotMascot> => {
  const color = requested?.color ?? (await nextBotColor(services))
  return applyBotMascotPatch({ color, hat: noItem.id, eyewear: noItem.id }, requested)
}

const previewMascot = async (
  services: CodevisorServerServices,
  botId: string | undefined,
  patch: BotMascotPatch | undefined
): Promise<BotMascot> => {
  if (botId === undefined) return newBotMascot(services, patch)

  const bot = await run(services.db.getBot(botId))
  if (bot === undefined) throw new HttpFailure(404, `Bot not found: ${botId}`)
  return applyBotMascotPatch(bot.mascot, patch)
}

const nextBotColor = async (services: CodevisorServerServices): Promise<string> => {
  const botCount = (await run(services.db.listBots)).length
  return botMascotColorRotation[botCount % botMascotColorRotation.length]!
}

const mascotOptions = async (services: CodevisorServerServices): Promise<BotMascotOptions> => {
  const { colors, hats, eyewear } = botMascotChoices()
  return { colors, hats, eyewear, nextBotMascot: await newBotMascot(services, undefined) }
}

const drawableConfig = (mascot: BotMascot): BotMascotConfig => {
  const hat = wornItem(botMascotHats, mascot.hat, mascot.hatColor)
  const eyewear = wornItem(botMascotEyewear, mascot.eyewear, mascot.eyewearColor)
  return {
    color: knownColor(mascot.color),
    hat: hat.id,
    hatColor: hat.color,
    eyewear: eyewear.id,
    eyewearColor: eyewear.color
  }
}

const knownColor = (color: string): NonNullable<BotMascotConfig["color"]> =>
  botMascotColors.find((option) => option.id === color)?.id ?? defaultBotMascotConfig.color

const wornItem = <Id extends string>(
  items: ReadonlyArray<ItemOption<Id>>,
  id: string,
  color: string = autoColor
): WornItem<Id> => {
  const item = items.find((option) => option.id === id)
  if (item === undefined) return { id: "none", color: autoColor }
  return { id: item.id, color: itemSwatch(item, color) }
}

const itemSwatch = (item: ItemOption<string>, color: string): SwatchChoice =>
  item.swatches.find((swatch) => swatch === color) ?? autoColor

const mascotFromQuery = (query: URLSearchParams): BotMascot => ({
  color: query.get("color") ?? "",
  hat: query.get("hat") ?? noItem.id,
  hatColor: query.get("hatColor") ?? autoColor,
  eyewear: query.get("eyewear") ?? noItem.id,
  eyewearColor: query.get("eyewearColor") ?? autoColor
})

const artRenderers: Readonly<Record<string, ArtRenderer>> = {
  "/v1/bot-mascots/image": (config, query) =>
    renderMascotStill(config, queryChoice(query, "framing", mascotFramings)),
  "/v1/bot-mascots/animation": (config, query) =>
    renderMascotLoop(config, queryChoice(query, "loop", mascotLoops))
}

const queryChoice = <Choice extends string>(
  query: URLSearchParams,
  name: string,
  choices: ReadonlyArray<Choice>
): Choice => {
  const value = query.get(name) ?? choices[0]!
  const found = choices.find((option) => option === value)
  if (found === undefined) throw new HttpFailure(400, `Unknown ${name}: ${value}`)
  return found
}

const writeRevalidated = (
  request: IncomingMessage,
  response: ServerResponse,
  file: RiveFile
): void => {
  if (request.headers["if-none-match"] !== file.etag) return writeFile(response, file)

  response.writeHead(304, revalidatedHeaders(file))
  response.end()
}

const writeFile = (response: ServerResponse, file: RiveFile): void => {
  response.writeHead(200, {
    ...revalidatedHeaders(file),
    "Content-Length": String(file.bytes.byteLength),
    "Content-Type": file.contentType
  })
  response.end(file.bytes)
}

const revalidatedHeaders = (file: RiveFile): Record<string, string> => ({
  "Cache-Control": "private, no-cache",
  ETag: file.etag
})

const writeArt = (
  response: ServerResponse,
  art: MascotArt,
  cacheControl = "private, max-age=31536000, immutable"
): void => {
  response.writeHead(200, {
    "Cache-Control": cacheControl,
    "Content-Length": String(art.bytes.byteLength),
    "Content-Type": art.contentType
  })
  response.end(art.bytes)
}

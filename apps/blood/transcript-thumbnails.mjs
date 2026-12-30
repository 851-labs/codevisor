import { publicSource } from "./conversation-visibility.mjs"
import { launchPacket } from "./launch-packet.mjs"
import { imagePacket, pictureKey, thumbnailPacket } from "./picture-wire.mjs"
import { validId } from "./records.mjs"

const thumbnailLimit = 8

export function pictureLine(line, page) {
  if (line?.user === true) return true
  return (
    line?.user === false &&
    typeof line.message === "string" &&
    pictureKey.test(line.message) &&
    !line.notice &&
    !line.streaming &&
    !line.isGenerating &&
    !line.outgoing &&
    chatPage(page) &&
    publicSource(line, "assistant")
  )
}

export function thumbnailTokens(page) {
  const tokens = new Set()
  if (!chatPage(page)) return tokens

  for (const line of page.lines.toReversed()) {
    if (!Array.isArray(line?.files) || !pictureLine(line, page)) continue
    for (const file of line.files.toReversed()) {
      if (!imagePreview(file)) continue
      tokens.add(file.preview)
      if (tokens.size === thumbnailLimit) return tokens
    }
  }
  return tokens
}

export async function frameInputs({ image, ...content }, { thumbnail }) {
  let thumbnails
  if (!image) thumbnails = await frameThumbnails(content, thumbnail)

  return async (display) => {
    const frame = { ...content, ...display }
    const startup = launchPacket(frame) + "\n"
    if (image) {
      const layers = await imagePacket(image, frame.lightbox ? frame : undefined)
      const input = Buffer.concat([...layers, Buffer.from(startup)])
      return { frame, mode: "--frame-picture", input }
    }
    if (!thumbnails) return { frame, mode: "--frame", input: startup }

    const input = Buffer.concat([...thumbnails, Buffer.from(startup)])
    return { frame, mode: "--frame-thumbnails", input }
  }
}

async function frameThumbnails(frame, load) {
  if (!load || !showsChat(frame)) return undefined

  const entries = []
  for (const token of thumbnailTokens(frame.page)) {
    const packet = await thumbnailPacket(token, load)
    if (packet) entries.push([Buffer.from(token, "ascii"), ...packet])
  }
  if (!entries.length) return undefined
  return [Buffer.from([entries.length]), ...entries.flat()]
}

function chatPage(page) {
  return (
    page?.ok === true &&
    validId(page.route) &&
    !page.archived &&
    !page.bot_scope &&
    !page.waiting &&
    page.document == null &&
    Array.isArray(page.lines)
  )
}

function imagePreview(file) {
  return file?.image === true && typeof file.preview === "string" && pictureKey.test(file.preview)
}

function showsChat(frame) {
  return (
    !frame.bots &&
    !frame.archive &&
    !frame.settings &&
    !frame.new_project &&
    !frame.opening &&
    !frame.new_tab &&
    !frame.side_chat &&
    !frame.follow &&
    !frame.file &&
    !frame.lightbox
  )
}

import { createReadStream } from "node:fs"
import { realpath } from "node:fs/promises"
import { join, sep } from "node:path"
import { Readable } from "node:stream"

import type { AttachmentRef } from "@codevisor/api"

import type { PostChatBatch, UploadBatch } from "./chat-uploads.js"
import type { makeRunnerFiles } from "./runner-files.js"

type Event = UploadBatch["events"][number]
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object"

const imageSource = async (source: unknown, dataDir: string) => {
  if (record(source)) {
    if (typeof source.result === "string" && source.result)
      return Readable.from([Buffer.from(source.result, "base64")])
    if (typeof source.savedPath === "string") {
      const root = await realpath(join(dataDir, "codex", "generated_images"))
      const path = await realpath(source.savedPath)
      if (path.startsWith(root + sep)) return createReadStream(path)
    }
  }
  throw new Error("Missing generated image")
}

export const withGeneratedImages = (
  files: ReturnType<typeof makeRunnerFiles>,
  post: PostChatBatch
): PostChatBatch => {
  const pending = new Map<number, AttachmentRef>()
  const convert = async (event: Event) => {
    const { payload } = event
    if (
      event.kind !== "session.output" ||
      !record(payload) ||
      payload.kind !== "image_generation" ||
      !("generatedImage" in payload)
    )
      return event
    const { generatedImage, ...published } = payload
    if (payload.status !== "completed") return { ...event, payload: published }
    try {
      let attachment = pending.get(event.seq)
      if (!attachment) {
        const { id, name, mimeType, kind, sizeBytes } = await files.save(
          await imageSource(generatedImage, files.dataDir),
          "Generated image.png",
          "image/png"
        )
        attachment = { fileId: id, name, mimeType, kind, sizeBytes }
        pending.set(event.seq, attachment)
      }
      return { ...event, payload: { ...published, rawOutput: { attachment } } }
    } catch {
      return {
        ...event,
        payload: {
          ...published,
          status: "failed",
          title: "Could not save generated image",
          rawOutput: { message: "The generated image could not be saved." }
        }
      }
    }
  }
  return async (chatId, batch) => {
    const events: Event[] = []
    for (const event of batch.events) events.push(await convert(event))
    const answer = await post(chatId, { ...batch, events })
    if (answer.kind === "committed")
      for (const event of events) if (event.seq <= answer.through) pending.delete(event.seq)
    return answer
  }
}

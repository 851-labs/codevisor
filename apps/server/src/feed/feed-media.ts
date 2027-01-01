import { isAbsolute } from "node:path"

import {
  decode,
  FEED_MEDIA_LIMIT,
  FleetFeedMediaChunk,
  FleetFeedMediaRequest,
  FLEET_FEED_MEDIA_PATH,
  type AttachmentRef,
  type FeedMedia,
  type FeedMediaInput,
  type FeedPost,
  type FileMetadata
} from "@codevisor/api"
import { mediaSize, type MediaSize } from "@codevisor/files"

import { captureAssistantFile } from "../routes/assistant-files.js"
import type { FleetCall } from "../routes/fleet-calls.js"
import { attachmentDiskFile } from "../server-attachments.js"
import {
  failureMessage,
  HttpFailure,
  run,
  swallowError,
  type CodevisorServerServices
} from "../server-context.js"

const CHUNK_BYTES = 4 * 1024 * 1024

export const capturedMedia = async (
  services: CodevisorServerServices,
  inputs: ReadonlyArray<FeedMediaInput>
): Promise<ReadonlyArray<FeedMedia>> => {
  if (inputs.length > FEED_MEDIA_LIMIT) {
    throw new HttpFailure(422, `A post can carry at most ${FEED_MEDIA_LIMIT} images or videos`)
  }
  const media: Array<FeedMedia> = []
  for (const input of inputs) media.push(await capturedItem(services, input))
  return media
}

export const mediaAttachments = async (
  services: CodevisorServerServices,
  post: FeedPost
): Promise<ReadonlyArray<AttachmentRef>> => {
  const attachments: Array<AttachmentRef> = []
  for (const { fileId, name, mimeType, sizeBytes } of post.media) {
    if ((await run(services.db.getFileMetadata(fileId))) === undefined) continue
    attachments.push({ fileId, name, mimeType, sizeBytes, kind: attachmentKind(mimeType) })
  }
  return attachments
}

export const copyMissingMedia = async (
  services: CodevisorServerServices,
  self: { readonly id: string; readonly name: string },
  holder: { readonly machineId: string; readonly media: ReadonlyArray<FeedMedia> }
): Promise<void> => {
  const machines = services.machines
  if (machines === undefined || holder.machineId === self.id) return

  const origin = { machineId: self.id, machineName: self.name }
  for (const item of holder.media) {
    if ((await run(services.db.getFileMetadata(item.fileId))) !== undefined) continue
    const fetchChunk = async (offset: number): Promise<Buffer> => {
      const request: FleetFeedMediaRequest = { fileId: item.fileId, offset }
      const answer = await machines.invoke(holder.machineId, FLEET_FEED_MEDIA_PATH, request, origin)
      return Buffer.from(decode(FleetFeedMediaChunk)(answer).data, "base64")
    }
    await storeCopy(services, item, chunksOf(item, fetchChunk))
  }
}

export const copyMissedMedia = async (
  services: CodevisorServerServices,
  self: { readonly id: string; readonly name: string }
): Promise<void> => {
  const machines = (await services.machines?.list()) ?? []
  const online = new Set(machines.filter((machine) => machine.online).map(({ id }) => id))
  for (const holder of await run(services.db.listFeedMedia)) {
    if (!online.has(holder.machineId)) continue
    await copyMissingMedia(services, self, holder).catch(swallowError)
  }
}

export const readFleetMedia = async (
  services: CodevisorServerServices,
  call: FleetCall,
  args: unknown
): Promise<FleetFeedMediaChunk> => {
  if (!call.verified) throw new HttpFailure(403, "Only machines on this account can read the feed")
  const { fileId, offset } = mediaRequestOf(args)
  const shared = (await run(services.db.listFeedMedia)).flatMap(({ media }) => media)
  if (!shared.some((item) => item.fileId === fileId)) throw notInFeed()
  const file = await run(services.db.getFileMetadata(fileId))
  if (file === undefined) throw notInFeed()

  const bytes = await services.attachments.read(file)
  return { data: bytes.subarray(offset, offset + CHUNK_BYTES).toString("base64") }
}

const notInFeed = (): HttpFailure => new HttpFailure(404, "That file isn't in the feed here")

const mediaRequestOf = (args: unknown): FleetFeedMediaRequest => {
  try {
    return decode(FleetFeedMediaRequest)(args)
  } catch {
    throw new HttpFailure(400, "Expected { fileId, offset }")
  }
}

async function* chunksOf(
  item: FeedMedia,
  fetchChunk: (offset: number) => Promise<Buffer>
): AsyncGenerator<Buffer> {
  let received = 0
  while (received < item.sizeBytes) {
    const chunk = await fetchChunk(received)
    if (chunk.byteLength === 0) throw new Error(`${item.name} ended early`)
    received += chunk.byteLength
    yield chunk
  }
}

const storeCopy = async (
  services: CodevisorServerServices,
  item: FeedMedia,
  chunks: AsyncIterable<Buffer>
): Promise<void> => {
  const stored = await services.attachments.putStream(chunks)
  if (stored.sha256 !== item.sha256) throw new Error(`${item.name} changed while copying`)
  await run(
    services.db.createDiskFile({
      id: item.fileId,
      name: item.name,
      mimeType: item.mimeType,
      sizeBytes: stored.sizeBytes,
      sha256: stored.sha256,
      kind: attachmentKind(item.mimeType),
      createdAt: new Date().toISOString()
    })
  )
}

const capturedItem = async (
  services: CodevisorServerServices,
  input: FeedMediaInput
): Promise<FeedMedia> => {
  const file = await run(services.db.getFileMetadata(await fileIdOf(services, input)))
  if (file === undefined) throw new HttpFailure(422, "That file isn't on this machine")
  if (!isShowable(file.mimeType)) {
    throw new HttpFailure(422, `${file.name} isn't an image or a video`)
  }
  const { id, name, mimeType, sizeBytes, sha256 } = file
  const size = await shownSize(services, file)
  return { fileId: id, name, mimeType, sizeBytes, sha256, ...size }
}

const shownSize = async (
  services: CodevisorServerServices,
  file: FileMetadata
): Promise<MediaSize | undefined> => {
  try {
    const { path } = await attachmentDiskFile(services, file.id)
    return await mediaSize(path, file.mimeType)
  } catch {
    return undefined
  }
}

const fileIdOf = async (
  services: CodevisorServerServices,
  input: FeedMediaInput
): Promise<string> => {
  if ("fileId" in input) return input.fileId
  if (!isAbsolute(input.path)) {
    throw new HttpFailure(422, `Media paths must be absolute: ${input.path}`)
  }
  try {
    return (await captureAssistantFile(services, { path: input.path })).fileId
  } catch (cause) {
    throw new HttpFailure(422, `Could not attach ${input.path}: ${failureMessage(cause)}`)
  }
}

const isShowable = (mimeType: string): boolean =>
  mimeType.startsWith("image/") || mimeType.startsWith("video/")

const attachmentKind = (mimeType: string): AttachmentRef["kind"] =>
  mimeType.startsWith("image/") ? "image" : "file"

import { constants } from "node:fs"
import { open, realpath } from "node:fs/promises"
import { basename, extname, resolve, sep, isAbsolute } from "node:path"
import { Readable } from "node:stream"
import { fileURLToPath } from "node:url"

import { MAX_UPLOAD_BYTES, type AttachmentRef } from "@codevisor/api"
import {
  attachmentRef,
  markdownFileReferences,
  replaceImages,
  toolImageCandidates
} from "@codevisor/chat-core"
import { mediaSizeIfShown } from "@codevisor/files"
import { filesystemMimeType, stringField } from "@codevisor/machine-routes"

import type { PostChatBatch, UploadBatch } from "./chat-uploads.js"
import type { makeRunnerFiles } from "./runner-files.js"

type Files = ReturnType<typeof makeRunnerFiles>
type Event = UploadBatch["events"][number]
type Payload = Record<string, unknown>
const record = (value: unknown): value is Payload =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const linkedFiles = new Set([
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".7z",
  ".csv",
  ".xlsx",
  ".docx",
  ".pptx",
  ".pdf",
  ".txt",
  ".rtf",
  ".wav",
  ".mp3",
  ".m4a",
  ".ogg",
  ".blend",
  ".usdz",
  ".glb",
  ".stl"
])

const localPath = async (target: string, cwd: string, data: string, privateDir: string) => {
  const sandbox = target.startsWith("sandbox:/mnt/data/")
  if (!sandbox && !target.startsWith("file://") && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target))
    return undefined
  const raw = sandbox ? target.slice("sandbox:/mnt/data/".length) : target
  const path = !sandbox && raw.startsWith("file://") ? fileURLToPath(raw) : decodeURIComponent(raw)
  if (
    !path ||
    path.startsWith("//") ||
    path.startsWith("#") ||
    path.includes("\0") ||
    path.split("/").includes("..")
  )
    return undefined
  if (sandbox && isAbsolute(path)) return undefined
  let root = cwd
  if (sandbox) root = data
  else if (isAbsolute(path)) {
    const roots = [cwd, data, "/tmp"]
      .map((dir) => resolve(dir))
      .toSorted((a, b) => b.length - a.length)
    const match = roots.find((dir) => path.startsWith(dir + sep))
    if (!match) return undefined
    root = match
  }
  const name = resolve(root, path)
  if (
    name
      .slice(root.length + 1)
      .split(sep)
      .some((part) => part.startsWith("."))
  )
    return undefined
  const [canonical, allowed, privateRoot] = await Promise.all([
    realpath(name),
    realpath(root),
    realpath(privateDir)
  ])
  if (!canonical.startsWith(allowed + sep) || canonical.startsWith(privateRoot + sep))
    return undefined
  if (
    canonical
      .slice(allowed.length + 1)
      .split(sep)
      .some((part) => part.startsWith("."))
  )
    return undefined
  return { canonical, name }
}

const captureArtifact = async (
  files: Files,
  cwd: string,
  target: string,
  embedded: boolean,
  data = "/mnt/data"
) => {
  const path = await localPath(target, cwd, data, files.dataDir)
  if (!path) return undefined
  const { canonical, name } = path
  const type = filesystemMimeType(name)
  const media = /^(image|video|audio)\//.test(type)
  if (!media && !linkedFiles.has(extname(name).toLowerCase())) return undefined
  if (embedded && !type.startsWith("image/")) return undefined
  const file = await open(
    canonical,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  )
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > MAX_UPLOAD_BYTES) return undefined
    const saved = await files.save(
      file.createReadStream({ autoClose: false }),
      basename(name),
      type
    )
    return { ...attachmentRef(saved), ...(await mediaSizeIfShown(canonical, type)) }
  } finally {
    await file.close()
  }
}

const captureToolImages = async (files: Files, payload: Payload) => {
  const candidates = toolImageCandidates(payload)
  const saved = new Map<object, AttachmentRef>()
  for (const [node, image] of candidates) {
    const name = "Tool image." + image.mimeType.split(/[/;+]/)[1]
    const source = Readable.from([Buffer.from(image.data, "base64")])
    const file = await files.save(source, name, image.mimeType).catch(() => undefined)
    if (file) saved.set(node, attachmentRef(file))
  }
  return {
    ...payload,
    content: replaceImages(payload.content, saved, true),
    rawOutput: replaceImages(payload.rawOutput, saved, true),
    ...(saved.size ? { toolImages: [...saved.values()] } : {})
  }
}

interface Message {
  key: string
  source: string
  last: number
  captured: Map<string, AttachmentRef>
}
const addReferences = async (
  files: Files,
  message: Message,
  cwd: string,
  chunk: string,
  data?: string
) => {
  const offset = message.source.length
  if (offset + chunk.length > 1_000_000) {
    message.source = ""
    message.last = 0
    return []
  }
  message.source += chunk
  if (!chunk.includes(")") || !message.source.includes("](")) return []
  const found = new Map<string, AttachmentRef>()
  for (const { target, end, embedded } of markdownFileReferences(message.source)) {
    if (end <= message.last) continue
    message.last = end
    if (found.has(target) || target.length > 4096 || found.size >= 1024) continue
    let file = message.captured.get(target)
    if (!file) {
      file = await captureArtifact(files, cwd, target, embedded, data).catch(() => undefined)
      if (!file) continue
      message.captured.set(target, file)
    }
    found.set(target, file)
  }
  return [...found].map(([target, attachment]) => ({ target, attachment }))
}

export const withRunnerArtifacts = (
  files: Files,
  cwdOf: (chatId: string) => string | undefined,
  post: PostChatBatch,
  data?: string
): PostChatBatch => {
  const messages = new Map<string, Message>()
  const pending = new Map<number, Event>()
  const convert = async (chatId: string, event: Event): Promise<Event> => {
    const { payload } = event
    if (!record(payload)) return event
    if (event.kind === "session.updated" && payload.turnState) messages.delete(chatId)
    if (event.kind !== "session.output") return event
    if (payload.sessionUpdate !== "agent_message_chunk") {
      if (payload.sessionUpdate === "tool_call" || payload.sessionUpdate === "tool_call_update")
        return { ...event, payload: await captureToolImages(files, payload) }
      return event
    }
    const cwd = cwdOf(chatId)
    const text = stringField(payload.content, "text")
    if (!cwd || !text || payload.parentToolCallId) return event
    const key = stringField(payload, "messageId") ?? ""
    let message = messages.get(chatId)
    if (!message || message.key !== key) {
      message = { key, source: "", last: 0, captured: new Map() }
      messages.set(chatId, message)
    }
    const captured = await addReferences(files, message, cwd, text, data)
    if (!captured.length) return event
    return { ...event, payload: { ...payload, runnerFiles: captured } }
  }
  return async (chatId, batch) => {
    const events: Event[] = []
    for (const event of batch.events) {
      const converted = pending.get(event.seq) ?? (await convert(chatId, event))
      pending.set(event.seq, converted)
      events.push(converted)
    }
    const answer = await post(chatId, { ...batch, events })
    if (answer.kind === "committed")
      for (const event of events) if (event.seq <= answer.through) pending.delete(event.seq)
    return answer
  }
}

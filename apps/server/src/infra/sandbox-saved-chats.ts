import {
  FLEET_SANDBOX_CHATS_PATH,
  SavedChatFileChunk,
  SavedChatItem,
  SavedChatList,
  type FileMetadata,
  type Sandbox,
  type SandboxChatsAction,
  type SavedChat,
  type SavedChatResume
} from "@codevisor/api"
import { Schema } from "effect"

import { askSandbox } from "./sandbox-remote-calls.js"
import type { SavedChatsManifest, SavedResumeFile } from "./sandbox-saved-chats-store.js"
import type { SandboxSetupProgress } from "./sandbox-setup-log.js"
import type { SandboxDeps } from "./sandboxes.js"

export const SAVED_CHAT_CHUNK_BYTES = 4 * 1024 * 1024
export const SAVED_CHAT_FILE_MAX_BYTES = 25 * 1024 * 1024
export const SAVED_CHAT_FILES_MAX_BYTES = 200 * 1024 * 1024
export const SAVED_CHAT_RESUME_MAX_BYTES = 100 * 1024 * 1024

export type KeptChats = Pick<Sandbox, "hasSavedChats" | "chatsLost">

type PlacedSandbox = Sandbox & { readonly machineId: string }

export type SavedChatsDeps = Pick<SandboxDeps, "savedChats" | "remoteTools" | "clock" | "log">

interface Saving {
  readonly deps: SavedChatsDeps
  readonly machine: PlacedSandbox
  readonly workspaceId: string
  readonly room: { left: number }
  readonly leftOut: Array<string>
}

const decodeList = Schema.decodeUnknownSync(SavedChatList)
const decodeItem = Schema.decodeUnknownSync(SavedChatItem)
const decodeChunk = Schema.decodeUnknownSync(SavedChatFileChunk)

export const keepChats = async (
  deps: SavedChatsDeps,
  machine: PlacedSandbox,
  workspaceId: string,
  maxBytes = Number.POSITIVE_INFINITY
): Promise<KeptChats> => {
  try {
    const saved = await saveChats(deps, machine, workspaceId, maxBytes)
    return saved === 0 ? {} : { hasSavedChats: true }
  } catch (cause) {
    await deps.savedChats.remove(workspaceId).catch(() => undefined)
    const chatsLost = `Its chats couldn't be saved when it was archived: ${messageOf(cause)}`
    deps.log(`Sandbox ${machine.name} (${machine.id}): ${chatsLost}`)
    return { chatsLost }
  }
}

export const keptChatsOf = (machine: Sandbox): KeptChats => ({
  ...(machine.hasSavedChats === true ? { hasSavedChats: true } : {}),
  ...(machine.chatsLost === undefined ? {} : { chatsLost: machine.chatsLost })
})

export const bringBackChats = async (
  deps: SavedChatsDeps,
  machine: PlacedSandbox,
  setup: SandboxSetupProgress
): Promise<void> => {
  const { workspaceId } = machine
  if (machine.restoresWorkspace !== true || workspaceId === undefined) return
  if (machine.chatsLost !== undefined)
    setup.log(`Its earlier chats weren't kept. ${machine.chatsLost}`)
  if (machine.hasSavedChats !== true) return

  const manifest = await deps.savedChats.manifest(workspaceId)
  if (manifest === undefined) {
    throw new Error(
      `The chats ${machine.name} had before it was archived aren't on this Mac. Restore it from the Mac that archived it.`
    )
  }
  const { format, chats, panes } = manifest
  for (const line of manifest.leftOut) setup.log(line)
  for (const chat of chats) await putBackChat(deps, machine, workspaceId, manifest, chat, setup)
  for (const pane of panes)
    await ask(deps, machine, { action: "restore_pane", format, workspaceId, pane })
  setup.log(
    `Brought back ${chats.length === 1 ? "1 chat with its" : `${String(chats.length)} chats with their`} history`
  )
}

export const forgetBroughtBackChats = async (
  deps: SavedChatsDeps,
  machine: Sandbox
): Promise<void> => {
  if (machine.restoresWorkspace !== true || machine.workspaceId === undefined) return

  await deps.savedChats.remove(machine.workspaceId)
}

const saveChats = async (
  deps: SavedChatsDeps,
  machine: PlacedSandbox,
  workspaceId: string,
  maxBytes: number
): Promise<number> => {
  const list = decodeList(await ask(deps, machine, { action: "list", workspaceId }))
  if (list.chats.length === 0) return 0

  await deps.savedChats.begin(workspaceId)
  const saving: Saving = {
    deps,
    machine,
    workspaceId,
    room: { left: maxBytes },
    leftOut: []
  }
  for (const chat of list.chats) await keepItems(saving, chat)
  const newestFirst = list.chats.toSorted(byLatestActivity)
  const resumes = await keepResumes(saving, newestFirst)
  const files = await keepFiles(saving, newestFirst)

  const chats = list.chats.map(({ session }) => {
    const resume = resumes.get(session.id)
    return {
      session,
      files: files.get(session.id) ?? [],
      ...(resume === undefined ? {} : { resume })
    }
  })
  const { leftOut } = saving
  for (const line of leftOut) deps.log(`Sandbox ${machine.name} (${machine.id}): ${line}`)
  const { format, panes } = list
  await deps.savedChats.finish(workspaceId, { format, chats, panes, leftOut })
  return chats.length
}

const byLatestActivity = (left: SavedChat, right: SavedChat): number =>
  latestActivity(right).localeCompare(latestActivity(left))

const latestActivity = ({ session }: SavedChat): string => session.updatedAt ?? session.createdAt

const keepItems = async (saving: Saving, { session, itemIds }: SavedChat): Promise<void> => {
  const { deps, machine, workspaceId, room } = saving
  for (const itemId of itemIds) {
    const item = decodeItem(await ask(deps, machine, { action: "item", itemId }))
    await deps.savedChats.addItem(workspaceId, session.id, item)
    room.left -= Buffer.byteLength(JSON.stringify(item))
  }
}

const keepFiles = async (
  saving: Saving,
  chats: ReadonlyArray<SavedChat>
): Promise<ReadonlyMap<string, ReadonlyArray<FileMetadata>>> => {
  const { deps, machine, workspaceId, room, leftOut } = saving
  const budget = { left: SAVED_CHAT_FILES_MAX_BYTES }
  const fetched = new Set<string>()
  const kept = new Map<string, ReadonlyArray<FileMetadata>>()
  for (const chat of chats) {
    const files: Array<FileMetadata> = []
    for (const file of chat.files) {
      const reason = fetched.has(file.id) ? undefined : leftOutReason(file, budget, room)
      if (reason !== undefined) {
        leftOut.push(leftOutLine(file, chat, reason))
        continue
      }
      if (!fetched.has(file.id)) await fetchFile(deps, machine, workspaceId, file)
      fetched.add(file.id)
      files.push(file)
    }
    kept.set(chat.session.id, files)
  }
  return kept
}

const keepResumes = async (
  saving: Saving,
  chats: ReadonlyArray<SavedChat>
): Promise<ReadonlyMap<string, SavedChatResume>> => {
  const kept = new Map<string, SavedChatResume>()
  for (const chat of chats) {
    const resume = await keepResume(saving, chat)
    if (resume !== undefined) kept.set(chat.session.id, resume)
  }
  return kept
}

const keepResume = async (
  { deps, machine, workspaceId, room, leftOut }: Saving,
  { session, resume }: SavedChat
): Promise<SavedChatResume | undefined> => {
  if (resume === undefined) return undefined
  const size = resume.files.reduce((total, file) => total + file.sizeBytes, 0)
  const tooBig = resumeTooBig(size, room)
  if (tooBig !== undefined) {
    leftOut.push(`${coldLine(session.title)}: its agent session is ${megabytes(size)}, ${tooBig}`)
    return undefined
  }
  room.left -= size
  try {
    for (const [index, file] of resume.files.entries()) {
      await fetchResumeFile(deps, machine, workspaceId, { sessionId: session.id, index }, file)
    }
    return resume
  } catch (cause) {
    leftOut.push(`${coldLine(session.title)}: ${messageOf(cause)}`)
    return undefined
  }
}

const resumeTooBig = (size: number, room: Saving["room"]): string | undefined => {
  if (size > SAVED_CHAT_RESUME_MAX_BYTES)
    return `over the ${megabytes(SAVED_CHAT_RESUME_MAX_BYTES)} kept per chat`
  if (size > room.left) return "more than the recovery copy had room for"
  return undefined
}

const coldLine = (title: string): string =>
  `The agent in the chat ${title} starts a new session with a recap instead of resuming`

const fetchResumeFile = async (
  deps: SavedChatsDeps,
  machine: PlacedSandbox,
  workspaceId: string,
  saved: SavedResumeFile,
  { path, sizeBytes }: SavedChatResume["files"][number]
): Promise<void> => {
  for (let offset = 0; offset < Math.max(sizeBytes, 1); offset += SAVED_CHAT_CHUNK_BYTES) {
    const length = SAVED_CHAT_CHUNK_BYTES
    const read = {
      action: "resume_file",
      sessionId: saved.sessionId,
      path,
      offset,
      length
    } as const
    const chunk = decodeChunk(await ask(deps, machine, read))
    await deps.savedChats.addResumeBytes(workspaceId, saved, Buffer.from(chunk.data, "base64"))
  }
}

const leftOutReason = (
  file: FileMetadata,
  budget: { left: number },
  room: Saving["room"]
): string | undefined => {
  if (file.sizeBytes > SAVED_CHAT_FILE_MAX_BYTES) {
    return `it is over the ${megabytes(SAVED_CHAT_FILE_MAX_BYTES)} kept per attachment`
  }
  if (file.sizeBytes > budget.left) {
    return `this sandbox's attachments passed the ${megabytes(SAVED_CHAT_FILES_MAX_BYTES)} kept per sandbox`
  }
  if (file.sizeBytes > room.left) return "the recovery copy had no room left for it"
  budget.left -= file.sizeBytes
  room.left -= file.sizeBytes
  return undefined
}

const leftOutLine = (file: FileMetadata, chat: SavedChat, reason: string): string =>
  `Left out the attachment ${file.name} (${megabytes(file.sizeBytes)}) from the chat ${chat.session.title}: ${reason}`

const fetchFile = async (
  deps: SavedChatsDeps,
  machine: PlacedSandbox,
  workspaceId: string,
  file: FileMetadata
): Promise<void> => {
  for (let offset = 0; offset < Math.max(file.sizeBytes, 1); offset += SAVED_CHAT_CHUNK_BYTES) {
    const action = {
      action: "file",
      fileId: file.id,
      offset,
      length: SAVED_CHAT_CHUNK_BYTES
    } as const
    const chunk = decodeChunk(await ask(deps, machine, action))
    await deps.savedChats.addFileBytes(workspaceId, file.id, Buffer.from(chunk.data, "base64"))
  }
}

const putBackChat = async (
  deps: SavedChatsDeps,
  machine: PlacedSandbox,
  workspaceId: string,
  manifest: SavedChatsManifest,
  chat: SavedChatsManifest["chats"][number],
  setup: SandboxSetupProgress
): Promise<void> => {
  const { format } = manifest
  const { session, files } = chat
  await ask(deps, machine, { action: "restore_chat", format, workspaceId, session, hidden: true })
  for await (const item of deps.savedChats.items(workspaceId, session.id)) {
    await ask(deps, machine, { action: "restore_item", format, sessionId: session.id, item })
  }
  for (const file of files) await sendFile(deps, machine, workspaceId, file)
  await putBackResume(deps, machine, workspaceId, manifest, chat, setup)
  const { agentSessionId } = session
  await ask(deps, machine, {
    action: "finish_chat",
    format,
    sessionId: session.id,
    fileIds: files.map((file) => file.id),
    workspaceId,
    restore: {
      startedAt: machine.createdAt,
      completedAt: new Date(deps.clock.now()).toISOString(),
      lines: aboutThisChatFirst(setup.lines(), session.title)
    },
    ...(agentSessionId === undefined ? {} : { agentSessionId })
  })
}

const aboutThisChatFirst = (lines: ReadonlyArray<string>, title: string): ReadonlyArray<string> => {
  const isAboutChat = (line: string): boolean => line.includes(`the chat ${title}`)
  return [...lines.filter(isAboutChat), ...lines.filter((line) => !isAboutChat(line))]
}

const putBackResume = async (
  deps: SavedChatsDeps,
  machine: PlacedSandbox,
  workspaceId: string,
  { format, leftOut }: SavedChatsManifest,
  { session, resume }: SavedChatsManifest["chats"][number],
  setup: SandboxSetupProgress
): Promise<void> => {
  const cold = coldLine(session.title)
  if (resume === undefined) {
    const isExplained = leftOut.some((line) => line.startsWith(cold))
    if (session.agentSessionId !== undefined && !isExplained) setup.log(cold)
    return
  }
  const { harnessId } = session
  try {
    for (const [index, { path, sizeBytes }] of resume.files.entries()) {
      const saved = { sessionId: session.id, index }
      for (let offset = 0; offset < Math.max(sizeBytes, 1); offset += SAVED_CHAT_CHUNK_BYTES) {
        const length = SAVED_CHAT_CHUNK_BYTES
        const bytes = await deps.savedChats.resumeBytes(workspaceId, saved, offset, length)
        const data = bytes.toString("base64")
        const write = { action: "restore_resume_file", format, harnessId, path, offset, data }
        await ask(deps, machine, { ...write, action: "restore_resume_file" })
      }
    }
  } catch (cause) {
    setup.log(`${cold}: ${messageOf(cause)}`)
  }
}

const sendFile = async (
  deps: SavedChatsDeps,
  machine: PlacedSandbox,
  workspaceId: string,
  file: FileMetadata
): Promise<void> => {
  for (let offset = 0; offset < Math.max(file.sizeBytes, 1); offset += SAVED_CHAT_CHUNK_BYTES) {
    const bytes = await deps.savedChats.fileBytes(
      workspaceId,
      file.id,
      offset,
      SAVED_CHAT_CHUNK_BYTES
    )
    const data = bytes.toString("base64")
    await ask(deps, machine, { action: "restore_file", file, offset, data })
  }
}

const ask = (
  deps: SavedChatsDeps,
  machine: PlacedSandbox,
  action: SandboxChatsAction
): Promise<unknown> =>
  askSandbox(deps, {
    machineId: machine.machineId,
    tool: FLEET_SANDBOX_CHATS_PATH,
    args: action,
    repeatable: true
  })

const megabytes = (bytes: number): string =>
  `${String(Math.max(1, Math.round(bytes / (1024 * 1024))))} MB`

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

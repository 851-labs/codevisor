import {
  FLEET_SANDBOX_CHATS_PATH,
  SavedChatFileChunk,
  SavedChatItem,
  SavedChatList,
  type FileMetadata,
  type Sandbox,
  type SandboxChatsAction,
  type SavedChat
} from "@codevisor/api"
import { Schema } from "effect"

import { askSandbox } from "./sandbox-remote-calls.js"
import type { SavedChatsManifest } from "./sandbox-saved-chats-store.js"
import type { SandboxSetupProgress } from "./sandbox-setup-log.js"
import type { SandboxDeps } from "./sandboxes.js"

export const SAVED_CHAT_CHUNK_BYTES = 4 * 1024 * 1024
export type KeptChats = Pick<Sandbox, "hasSavedChats" | "chatsLost">

type PlacedSandbox = Sandbox & { readonly machineId: string }

export type SavedChatsDeps = Pick<SandboxDeps, "savedChats" | "remoteTools" | "clock" | "log">

interface Saving {
  readonly deps: SavedChatsDeps
  readonly machine: PlacedSandbox
  readonly workspaceId: string
  readonly fetched: Set<string>
}

const decodeList = Schema.decodeUnknownSync(SavedChatList)
const decodeItem = Schema.decodeUnknownSync(SavedChatItem)
const decodeChunk = Schema.decodeUnknownSync(SavedChatFileChunk)

export const keepChats = async (
  deps: SavedChatsDeps,
  machine: PlacedSandbox,
  workspaceId: string
): Promise<KeptChats> => {
  try {
    const saved = await saveChats(deps, machine, workspaceId)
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
  workspaceId: string
): Promise<number> => {
  const list = decodeList(await ask(deps, machine, { action: "list", workspaceId }))
  if (list.chats.length === 0) return 0

  await deps.savedChats.begin(workspaceId)
  const saving: Saving = { deps, machine, workspaceId, fetched: new Set() }
  const chats: Array<SavedChatsManifest["chats"][number]> = []
  for (const chat of list.chats) {
    await keepChat(saving, chat)
    const { session, files, resume } = chat
    chats.push({ session, files, ...(resume === undefined ? {} : { resume }) })
  }
  await deps.savedChats.finish(workspaceId, {
    format: list.format,
    chats,
    panes: list.panes,
    leftOut: []
  })
  return chats.length
}

const keepChat = async (saving: Saving, { session, itemIds, files, resume }: SavedChat) => {
  const { deps, machine, workspaceId, fetched } = saving
  for (const itemId of itemIds) {
    const item = decodeItem(await ask(deps, machine, { action: "item", itemId }))
    await deps.savedChats.addItem(workspaceId, session.id, item)
  }
  for (const file of files) {
    if (fetched.has(file.id)) continue
    await copyChunks(
      saving,
      file.name,
      file.sizeBytes,
      { action: "file", fileId: file.id },
      (bytes) => deps.savedChats.addFileBytes(workspaceId, file.id, bytes)
    )
    fetched.add(file.id)
  }
  if (!resume) return
  for (const [index, file] of resume.files.entries()) {
    const saved = { sessionId: session.id, index }
    await copyChunks(
      saving,
      file.path,
      file.sizeBytes,
      { action: "resume_file", sessionId: session.id, path: file.path },
      (bytes) => deps.savedChats.addResumeBytes(workspaceId, saved, bytes)
    )
  }
}

type ChunkSource =
  | { action: "file"; fileId: string }
  | { action: "resume_file"; sessionId: string; path: string }

const copyChunks = async (
  { deps, machine }: Saving,
  name: string,
  size: number,
  source: ChunkSource,
  append: (bytes: Buffer) => Promise<void>
) => {
  for (let offset = 0; offset < Math.max(size, 1); offset += SAVED_CHAT_CHUNK_BYTES) {
    const expected = Math.min(size - offset, SAVED_CHAT_CHUNK_BYTES)
    const action = { ...source, offset, length: Math.max(expected, 1) }
    const chunk = decodeChunk(await ask(deps, machine, action))
    const bytes = Buffer.from(chunk.data, "base64")
    if (bytes.length !== expected) throw new Error(`Incomplete file while saving ${name}`)
    await append(bytes)
  }
}

const coldLine = (title: string): string =>
  `The agent in the chat ${title} starts a new session with a recap instead of resuming`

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

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

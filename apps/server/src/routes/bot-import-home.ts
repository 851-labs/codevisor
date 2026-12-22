import { randomUUID } from "node:crypto"
import { appendFile, chmod, mkdir, mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { BotHomeEntry, BotImportAction } from "@codevisor/api"
import { isSafeRelativePath } from "@codevisor/worktrees"

import { HttpFailure, swallowError } from "../server-context.js"
import type { BotHome } from "./bot-home-files.js"

interface PendingHome {
  readonly owner: string
  readonly root: string
  readonly expiration: NodeJS.Timeout
}

const pending = new Map<string, PendingHome>()
const idleTimeout = 10 * 60 * 1000

export const receiveBotHome = async (
  owner: string,
  action: Extract<BotImportAction, { action: "home" }>
): Promise<string> => {
  let root = takeHome(owner, action.token)
  if (root === undefined) root = await mkdtemp(join(tmpdir(), "codevisor-bot-home-"))
  try {
    for (const entry of action.entries) await writeEntry(root, entry)
    return holdHome(owner, root)
  } catch (cause) {
    await discard(root)
    throw cause
  }
}

export const withImportedHome = async <T>(
  owner: string,
  token: string | undefined,
  create: (source: BotHome | undefined) => Promise<T>
): Promise<T> => {
  const root = takeHome(owner, token)
  if (root === undefined) return create(undefined)

  try {
    return await create({ rootPath: root, projects: [] })
  } finally {
    await discard(root)
  }
}

const holdHome = (owner: string, root: string): string => {
  const token = randomUUID()
  const expiration = setTimeout(() => {
    pending.delete(token)
    void discard(root)
  }, idleTimeout).unref()
  pending.set(token, { owner, root, expiration })
  return token
}

const takeHome = (owner: string, token: string | undefined): string | undefined => {
  if (token === undefined) return undefined
  const home = pending.get(token)
  if (home?.owner !== owner) throw new HttpFailure(409, "Bot file transfer expired. Fork again.")

  pending.delete(token)
  clearTimeout(home.expiration)
  return home.root
}

const discard = (root: string) => rm(root, { recursive: true, force: true }).catch(swallowError)

const writeEntry = async (root: string, entry: BotHomeEntry): Promise<void> => {
  if (!validPath(entry.path)) throw new HttpFailure(422, "Invalid bot file path")
  const target = join(root, entry.path)
  if (entry.kind === "directory") return mkdir(target)

  const { offset, data, mode } = entry
  if (offset !== 0 && (await stat(target)).size !== offset) {
    throw new HttpFailure(422, `Incomplete transfer of ${entry.path}`)
  }
  await appendFile(target, data, {
    flag: offset === 0 ? "wx" : "a",
    encoding: "base64",
    mode: 0o600
  })
  if (mode !== undefined) await chmod(target, mode & 0o777)
}

const validPath = (path: string): boolean =>
  isSafeRelativePath(path) &&
  path !== "." &&
  !path.includes("\0") &&
  path.split("/")[0]!.toLowerCase() !== "agents.md"

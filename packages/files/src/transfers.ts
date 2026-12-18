import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { open, rename, rm, stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { PassThrough, type Readable } from "node:stream"
import { pipeline } from "node:stream/promises"

import { tarExecutable } from "@codevisor/processes/commands"

import { claimKeptBothPath } from "./kept-both.js"

export interface ByteRange {
  readonly start: number
  readonly end: number
}

export type UploadConflict = "keepBoth" | "replace"

export const readBytes = async (path: string, range?: ByteRange): Promise<Readable> =>
  createReadStream(path, range === undefined ? {} : { start: range.start, end: range.end })

export const receiveFile = async (
  target: string,
  body: Readable,
  conflict: UploadConflict
): Promise<string> => placeStagedUpload(await stageUpload(body, target), target, conflict)

const stageUpload = async (body: Readable, target: string): Promise<string> => {
  const staged = join(dirname(target), `.${basename(target)}.${randomUUID()}.codevisor-upload`)
  try {
    await pipeline(body, createWriteStream(staged, { flags: "wx" }))
    return staged
  } catch (cause) {
    await discard(staged)
    throw cause
  }
}

const placeStagedUpload = async (
  staged: string,
  target: string,
  conflict: UploadConflict
): Promise<string> => {
  let reserved: string | undefined
  try {
    const path = await placement(target, conflict)
    if (conflict === "keepBoth") reserved = path
    await rename(staged, path)
    return path
  } catch (cause) {
    await discard(staged)
    if (reserved !== undefined) await discard(reserved)
    throw cause
  }
}

const placement = async (target: string, conflict: UploadConflict): Promise<string> => {
  if (conflict === "replace") return target
  return claimKeptBothPath(target, "file", reserveEmptyFile)
}

const reserveEmptyFile = async (candidate: string): Promise<void> => {
  const handle = await open(candidate, "wx")
  await handle.close()
}

const discard = (path: string): Promise<void> => rm(path, { force: true })

export const archiveItem = async (path: string): Promise<Readable> => {
  await stat(path)
  const tar = spawn(tarExecutable, ["-c", "-f", "-", "-C", dirname(path), `./${basename(path)}`], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"]
  })
  const archive = new PassThrough()
  tar.stdout.pipe(archive, { end: false })
  tar.once("error", (cause) => archive.destroy(cause))
  tar.once("close", (code) => {
    if (code === 0) archive.end()
    else archive.destroy(new Error(`tar exited with ${code}`))
  })
  archive.once("close", () => {
    if (tar.exitCode === null && tar.signalCode === null) tar.kill()
  })
  return archive
}

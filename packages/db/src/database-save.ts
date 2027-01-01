import { copyFile, open, rename, rm } from "node:fs/promises"
import { dirname } from "node:path"

import Database from "better-sqlite3"

import { rememberCopies, rememberedCopies, savedCopyAt } from "./saved-copies.js"

export interface DatabasePlaces {
  readonly filename: string
  readonly savedCopy: string
}

export const saveDatabase = async ({ filename, savedCopy }: DatabasePlaces): Promise<void> => {
  const snapshot = `${filename}.snapshot`
  const incoming = `${savedCopy}.next`
  try {
    await copySnapshot(filename, snapshot)
    await copyFile(snapshot, incoming)
    await stampAndFlush(incoming)

    const lastSaved = (await rememberedCopies(filename)).slice(-1)
    await rememberCopies(filename, [...lastSaved, await savedCopyAt(incoming)])
    await rename(incoming, savedCopy)
    if (process.platform !== "win32") await flushFolder(dirname(savedCopy))
  } finally {
    await Promise.all([snapshot, incoming].map((path) => rm(path, { force: true })))
  }
}

const copySnapshot = async (filename: string, snapshot: string): Promise<void> => {
  await rm(snapshot, { force: true })
  const sqlite = new Database(filename, { readonly: true })
  try {
    sqlite.exec(snapshotSql.begin)
    sqlite.prepare(snapshotSql.pin).get()
    await sqlite.backup(snapshot)
  } finally {
    sqlite.close()
  }
}

const snapshotSql = {
  begin: "begin",
  pin: "select count(*) from sqlite_schema"
}

const stampAndFlush = async (path: string): Promise<void> => {
  const file = await open(path, "r+")
  try {
    const wholeSeconds = Math.floor(Date.now() / 1000)
    await file.utimes(wholeSeconds, wholeSeconds)
    await file.sync()
  } finally {
    await file.close()
  }
}

const flushFolder = async (path: string): Promise<void> => {
  const folder = await open(path, "r")
  try {
    await folder.sync()
  } finally {
    await folder.close()
  }
}

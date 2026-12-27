import { randomUUID } from "node:crypto"
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { dirname, join } from "node:path"

import { validId } from "./records.mjs"

const maxFavorites = 64
const maxModelLength = 256
const maxProfileBytes = 64 * 1024

export function modelFavorites(repo) {
  const root = lstatSync(repo, { bigint: true })

  function storagePath(create = false) {
    if (!root.isDirectory() || dirname(repo) === repo || realpathSync.native(repo) !== repo)
      throw new Error("Invalid Blood worktree root")
    if (!sameFile(root, lstatSync(repo, { bigint: true })))
      throw new Error("Blood worktree changed")
    return profilePath(repo, create)
  }

  function load() {
    return readProfile(storagePath()).favorites
  }

  function set(change) {
    const key = modelKey(change)
    const { favorite } = change
    if (typeof favorite !== "boolean") throw new Error("Expected a boolean favorite flag")

    const { profile, favorites, previous } = readProfile(storagePath())
    const index = favorites.findIndex(
      (item) => item.harnessID === key.harnessID && item.modelValue === key.modelValue
    )
    if (favorite === (index !== -1)) return favorites

    const entries = profile.composer.favoriteModels
    if (favorite) {
      if (entries.length >= maxFavorites) throw new Error("Too many favorite models")
      entries.push(key)
    } else entries.splice(index, 1)

    writeProfile(storagePath(true), profile, previous)
    return entries.map(modelKey)
  }

  return { load, set }
}

function modelKey(value) {
  const { harnessID, modelValue } = value ?? {}
  if (!validId(harnessID)) throw new Error("Invalid favorite harness ID")
  if (!validModel(modelValue)) throw new Error("Invalid favorite model value")
  return { harnessID, modelValue }
}

function validModel(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxModelLength &&
    value.isWellFormed() &&
    !/\p{Cc}/u.test(value)
  )
}

function readProfile(path) {
  const previous = path && profileStat(path)
  const profile = previous ? readFile(path, previous) : {}
  if (!record(profile)) throw new Error("Invalid Blood model picker profile")
  if (profile.composer === undefined) profile.composer = {}
  if (!record(profile.composer)) throw new Error("Invalid Blood composer settings")
  if (profile.composer.favoriteModels === undefined) profile.composer.favoriteModels = []

  const entries = profile.composer.favoriteModels
  if (!Array.isArray(entries)) throw new Error("Invalid favorite models")
  if (entries.length > maxFavorites) throw new Error("Too many favorite models")
  const favorites = entries.map(modelKey)
  const ids = new Set(favorites.map((item) => item.harnessID + ":" + item.modelValue))
  if (ids.size !== entries.length) throw new Error("Duplicate favorite model")
  return { profile, favorites, previous }
}

function record(value) {
  return (
    value !== null && typeof value === "object" && !Array.isArray(value) && !JSON.isRawJSON(value)
  )
}

function profilePath(repo, create) {
  let folder = repo
  for (const part of ["tmp", "blood", "profile"]) {
    folder = join(folder, part)
    let info = lstatSync(folder, { throwIfNoEntry: false })
    if (!info) {
      if (!create) return undefined
      mkdirSync(folder, { mode: 0o700 })
      info = lstatSync(folder)
    }
    if (!info.isDirectory() || realpathSync.native(folder) !== folder)
      throw new Error("Invalid Blood profile directory")
  }
  return join(folder, "model-picker.json")
}

function profileStat(path) {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!info) return undefined
  if (!info.isFile() || info.nlink !== 1n) throw new Error("Unsafe Blood model picker file")
  if (info.size > maxProfileBytes) throw new Error("Blood model picker profile too large")
  return info
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs
}

function checkVersion(previous, current) {
  if (!previous && !current) return
  const unchanged =
    previous &&
    current &&
    sameFile(previous, current) &&
    previous.ctimeNs === current.ctimeNs &&
    previous.size === current.size &&
    current.nlink === 1n
  if (!unchanged) throw new Error("Blood model picker profile changed")
}

function readFile(path, previous) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    checkVersion(previous, fstatSync(file, { bigint: true }))
    const bytes = Buffer.alloc(Number(previous.size) + 1)
    const count = readSync(file, bytes)
    if (count !== bytes.length - 1) throw new Error("Incomplete Blood model picker profile")
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, count))
    return parseProfile(text)
  } finally {
    closeSync(file)
  }
}

function parseProfile(text) {
  let savedFields = 0
  const profile = JSON.parse(text, (key, value, context) => {
    if (typeof value === "number") return JSON.rawJSON(context.source)
    if (record(value)) savedFields += Object.keys(value).length
    return value
  })

  const outsideStrings = text.replace(/"(?:[^"\\]|\\.)*"/gu, "")
  const fieldCount = outsideStrings.match(/:/g)?.length ?? 0
  if (savedFields !== fieldCount) throw new Error("Duplicate Blood model picker field")
  return profile
}

function writeProfile(path, profile, previous) {
  const text = JSON.stringify(profile) + "\n"
  if (Buffer.byteLength(text) > maxProfileBytes)
    throw new Error("Blood model picker profile too large")

  const temporary = path + "." + randomUUID()
  const file = openSync(temporary, "wx", 0o600)
  try {
    try {
      writeFileSync(file, text, { flush: true })
    } finally {
      closeSync(file)
    }
    checkVersion(previous, profileStat(path))
    renameSync(temporary, path)
  } catch (error) {
    unlinkSync(temporary)
    throw error
  }
}

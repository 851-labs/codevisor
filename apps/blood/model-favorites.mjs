import { isProfileRecord, localProfile } from "./local-profile.mjs"
import { validId } from "./records.mjs"

const maxFavorites = 64
const maxModelLength = 256

export function modelFavorites(repo) {
  const readProfile = localProfile(repo, "model-picker")

  function load() {
    return favoriteModels(readProfile().profile)
  }

  function set(change) {
    const key = modelKey(change)
    const { favorite } = change
    if (typeof favorite !== "boolean") throw new Error("Expected a boolean favorite flag")

    const { profile, save } = readProfile()
    const favorites = favoriteModels(profile)
    const index = favorites.findIndex(
      (item) => item.harnessID === key.harnessID && item.modelValue === key.modelValue
    )
    if (favorite === (index !== -1)) return favorites

    const entries = profile.composer.favoriteModels
    if (favorite) {
      if (entries.length >= maxFavorites) throw new Error("Too many favorite models")
      entries.push(key)
    } else entries.splice(index, 1)

    save()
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

function favoriteModels(profile) {
  if (profile.composer === undefined) profile.composer = {}
  if (!isProfileRecord(profile.composer)) throw new Error("Invalid Blood composer settings")
  if (profile.composer.favoriteModels === undefined) profile.composer.favoriteModels = []

  const entries = profile.composer.favoriteModels
  if (!Array.isArray(entries)) throw new Error("Invalid favorite models")
  if (entries.length > maxFavorites) throw new Error("Too many favorite models")
  const favorites = entries.map(modelKey)
  const ids = new Set(favorites.map((item) => item.harnessID + ":" + item.modelValue))
  if (ids.size !== entries.length) throw new Error("Duplicate favorite model")
  return favorites
}

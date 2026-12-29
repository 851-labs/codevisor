import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { fileIconCatalog, harnessArt } from "../artwork.mjs"

const batchSize = 32

export async function buildArtwork(repo) {
  const crewModule = pathToFileURL(resolve(repo, "apps/blood/crew.mjs"))
  const { botCrew } = await import(crewModule.href)
  const [harness, crew, catalog] = await Promise.all([
    harnessArt(repo),
    botCrew(),
    buildFileIcons(repo)
  ])
  return { ...harness, crew: crew.toString("base64"), ...catalog }
}

async function buildFileIcons(repo) {
  const { aliases, types, variants } = fileIconCatalog(repo)
  const names = [...types].toSorted((a, b) => (a < b ? -1 : Number(a > b)))
  const entries = []
  for (let start = 0; start < names.length; start += batchSize) {
    const batch = names.slice(start, start + batchSize)
    const rendered = await Promise.all(batch.map((type) => encodeIcon(type, variants)))
    entries.push(...rendered)
  }
  return { aliases, icons: Object.fromEntries(entries) }
}

async function encodeIcon(type, variants) {
  const images = await variants(type)
  if (images.some((image) => !image.length)) throw new Error(`Missing file artwork for ${type}`)
  return [type, images.map((image) => image.toString("base64"))]
}

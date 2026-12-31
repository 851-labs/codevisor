import {
  checkedRaster,
  clipboardPng,
  reducePicture,
  thumbnailHeight,
  thumbnailWidth
} from "./staging.mjs"

export const pictureKey = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

const thumbnailPrefix = "@picture:thumbnail:"
const sourceRoute =
  /^@(copy-)?picture:(draft|chat|workspace):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?::(\d{1,5})x(\d{1,5})@(\d{1,4}))?$/

export function pixels({ width, height, pixels: data }) {
  if (
    ![width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= 2048) ||
    !Buffer.isBuffer(data) ||
    data.length !== width * height * 4
  )
    throw new Error("Invalid picture dimensions")
  const header = Buffer.alloc(4)
  header.writeUInt16BE(width)
  header.writeUInt16BE(height, 2)
  return [header, data]
}

function displaySizes({ width, height }, viewport) {
  const sizes = []
  const fit =
    viewport &&
    viewport.scale *
      Math.min(Math.min(1500, viewport.width - 128) / width, (viewport.height - 119) / height)
  if (fit > 0 && fit < 0.75) {
    sizes.push({
      width: Math.max(1, Math.round(width * fit)),
      height: Math.max(1, Math.round(height * fit))
    })
  }
  const fitted = Math.max(sizes[0]?.width ?? 0, sizes[0]?.height ?? 0)
  let w = width,
    h = height
  while (Math.max(w, h) > 256) {
    w = Math.ceil(w / 2)
    h = Math.ceil(h / 2)
    const ratio = fitted / Math.max(w, h)
    if (ratio < 0.7 || ratio > 1.35) sizes.push({ width: w, height: h })
  }
  return sizes.toSorted((a, b) => Math.max(b.width, b.height) - Math.max(a.width, a.height))
}

export async function imagePacket(picture, viewport) {
  const packet = pixels(picture)
  const sizes = displaySizes(picture, viewport)
  packet.push(Buffer.from([sizes.length]))
  for (const size of sizes) {
    const layer = await reducePicture(picture, size)
    packet.push(...pixels({ ...size, pixels: layer }))
  }
  return packet
}

export async function workspaceResponse(route, open) {
  if (
    !/^@workspace-picture:(file:[a-z0-9_-]{1,128}|preview:\d{1,4}|@source:[a-f0-9-]{36})$/i.test(
      route
    )
  )
    return [Buffer.alloc(4)]
  try {
    const picture = await open(route)
    if (typeof picture.exportKey !== "string" || !pictureKey.test(picture.exportKey))
      return [Buffer.alloc(4)]
    return [...(await imagePacket(picture)), Buffer.from(picture.exportKey, "ascii")]
  } catch {
    return [Buffer.alloc(4)]
  }
}

export async function thumbnailPacket(token, load) {
  if (typeof token !== "string" || !pictureKey.test(token) || !load) return undefined
  try {
    const picture = await load(token)
    if (picture.width > thumbnailWidth || picture.height > thumbnailHeight) return undefined
    return [...pixels(picture), Buffer.from([0])]
  } catch {
    return undefined
  }
}

export async function pictureResponse(route, files, chat, thumbnail) {
  if (typeof route !== "string") return [Buffer.alloc(4)]
  if (route.startsWith(thumbnailPrefix)) {
    const packet = await thumbnailPacket(route.slice(thumbnailPrefix.length), thumbnail)
    return packet ?? [Buffer.alloc(4)]
  }
  const match = sourceRoute.exec(route)
  if (!match || match[1] || match[2] === "workspace") return [Buffer.alloc(4)]
  try {
    const viewport = match[4] && {
      width: Number(match[4]),
      height: Number(match[5]),
      scale: Number(match[6]) / 1000
    }
    if (viewport && (viewport.width < 420 || viewport.height < 320 || viewport.scale <= 0))
      return [Buffer.alloc(4)]
    const image = await (match[2] === "draft" ? files.picture(match[3]) : chat(match[3]))
    return await imagePacket(image, viewport)
  } catch {
    return [Buffer.alloc(4)]
  }
}

function bytesPacket(bytes, limit) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > limit) return [Buffer.alloc(4)]
  const header = Buffer.alloc(4)
  header.writeUInt32BE(bytes.length)
  return [header, bytes]
}

export async function originalResponse(route, workspaceOriginal) {
  const prefix = "@workspace-original:"
  const key = route.slice(prefix.length)
  if (!route.startsWith(prefix) || !pictureKey.test(key)) return [Buffer.alloc(4)]
  try {
    const { original, mimeType } = checkedRaster(await workspaceOriginal(key))
    if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) return [Buffer.alloc(4)]
    return bytesPacket(original, 32 * 1024 * 1024)
  } catch {
    return [Buffer.alloc(4)]
  }
}

export async function copyResponse(route, files, original, workspaceOriginal) {
  const match = sourceRoute.exec(route)
  if (!match?.[1] || match[4]) return [Buffer.alloc(4)]
  try {
    const key = match[3]
    const read = match[2] === "workspace" ? workspaceOriginal : original
    const bytes = await (match[2] === "draft" ? files.original(key) : read(key))
    return bytesPacket(await clipboardPng(bytes), 64 * 1024 * 1024)
  } catch {
    return [Buffer.alloc(4)]
  }
}

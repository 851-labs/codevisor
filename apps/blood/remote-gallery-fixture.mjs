import { randomUUID } from "node:crypto"

import { later, mirrorTranscript } from "./delivery-fixture.mjs"

export function exampleLinks(data) {
  const session = data.page.session
  const workspace = session.workspaceId
  const guide = {
    url: "https://garden.example.org/labels?view=studio#pages",
    title: "Lake Studio planting guide",
    itemId: data.page.items.at(-1).id,
    createdAt: later,
    sessionId: session.id
  }
  const cursor = Buffer.from(JSON.stringify([later, guide.itemId])).toString("base64url")
  const first = { links: [guide], nextBefore: cursor }
  const next = {
    links: [{ ...guide, url: "https://studio.example.org/sketches", title: "Elevation sketches" }]
  }
  const path = "workspaces/" + workspace + "/links?limit=60"
  const second = path + "&before=" + cursor
  const pages = new Map([
    [path, first],
    [second, next]
  ])
  const reads = []
  const sample = { path, second, guide, first, next, reads }
  const get = data.get
  data.get = async (route) => {
    if (!pages.has(route)) return get(route)
    reads.push(route)
    const value = structuredClone(pages.get(route))
    await sample.after?.(route)
    return value
  }
  return sample
}

export function examplePhotos(data, photo, movie) {
  const item = data.page.items[0]
  const session = data.page.session
  delete item.clientActionId
  item.id = randomUUID()
  item.attachments = movie ? [photo, movie] : [photo]
  mirrorTranscript(data.page)
  const origin = {
    sessionId: session.id,
    itemId: item.id,
    createdAt: item.createdAt,
    source: "message"
  }
  const record = { ...origin, attachment: photo }
  const cursor = Buffer.from(JSON.stringify([origin.createdAt, photo.fileId])).toString("base64url")
  const first = { media: [record], ...(movie && { nextBefore: cursor }) }
  const next = { media: [{ ...origin, attachment: movie, durationSeconds: 16.8 }] }
  const path = "workspaces/" + session.workspaceId + "/media?limit=60"
  const second = path + "&before=" + cursor
  const get = data.get
  data.get = async (route) => {
    if (route === path) return structuredClone(first)
    if (route === second && movie) return structuredClone(next)
    return get(route)
  }
  return { path, second, first, next, item, record }
}

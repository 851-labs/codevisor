import { ChatPictures } from "./chat-pictures.mjs"
import { chatTransfers } from "./chat-transfers.mjs"
import { markupWriter } from "./markup.mjs"
import { decodePicture } from "./staging.mjs"
import { videoChannel } from "./video-wire.mjs"
import { workspaceMedia } from "./workspace-media.mjs"

function source({ verify, inspect, download, documents, botMedia, recheck, gallery }) {
  const pictures = new ChatPictures({
    documents,
    recheck,
    botMedia,
    verify,
    inspect,
    download(id, deadline = AbortSignal.timeout(12000), size) {
      return download(id, false, deadline, size)
    }
  })
  const media =
    gallery && workspaceMedia(gallery.context, gallery.get, download, (key) => pictures.video(key))
  const video = media?.video ?? videoChannel({ download, verify: (key) => pictures.video(key) })
  return { pictures, download, verify, media, video, offer: pictures.offer.bind(pictures) }
}

function videoPlayer(channel) {
  let current
  function close() {
    current?.close()
    current = undefined
  }
  function poll(request, key, offset) {
    const reader = channel(key).video
    if (current !== reader) {
      close()
      if (!reader || offset !== 0) throw new Error("Video unavailable")
      current = reader
    }
    return reader.poll(request, key, offset)
  }
  return { close, poll }
}

export function chatPictures(port, signal, verify, inspect, gallery) {
  function download(id, preview, deadline) {
    const url = "http://127.0.0.1:" + port + "/v1/files/" + encodeURIComponent(id)
    return fetch(url + (preview ? "?preview=1" : ""), {
      redirect: "error",
      signal: AbortSignal.any([signal, deadline])
    })
  }
  const local = source({
    gallery,
    documents: !!gallery,
    botMedia: gallery?.botMedia,
    verify,
    inspect,
    download
  })
  const { media } = local
  const peers = new Set()

  function remote(options) {
    const peer = source({ ...options, documents: true, recheck: true })
    peers.add(peer)
    function close() {
      peers.delete(peer)
      peer.video.close()
    }
    if (options.signal.aborted) close()
    else options.signal.addEventListener("abort", close, { once: true })
    return { offer: peer.offer, media: peer.media }
  }

  function channel(token) {
    for (const peer of peers) if (peer.media?.has(token) || peer.pictures.owns(token)) return peer
    return local
  }

  const video = gallery && videoPlayer(channel)
  const transfers =
    gallery &&
    chatTransfers(
      {
        document(token) {
          const item = channel(token)
          return { ...item.pictures.document(token), download: item.download }
        }
      },
      download,
      signal
    )
  function original(token) {
    const room = channel(token)
    return room.media?.has(token) ? room.media.original(token) : room.pictures.read(token)
  }
  function thumbnail(token) {
    const room = channel(token)
    return room.media?.has(token) ? room.media.thumbnail(token) : room.pictures.thumbnail(token)
  }
  async function picture(token) {
    const room = channel(token)
    const data = await original(token)
    const result = await decodePicture(data)
    await room.verify()
    if (channel(token) !== room) throw new Error("Picture unavailable")
    return result
  }
  return {
    media,
    remote: gallery ? remote : undefined,
    markup: markupWriter((token) => channel(token).pictures.markupSource(token), verify),
    offer: local.offer,
    async close() {
      video?.close()
      local.video.close()
      for (const peer of peers) peer.video.close()
      peers.clear()
      await transfers?.close()
    },
    callbacks: { picture, video, thumbnail, original, chatFile: transfers?.request }
  }
}

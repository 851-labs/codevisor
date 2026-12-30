import { ChatPictures } from "./chat-pictures.mjs"
import { chatTransfers } from "./chat-transfers.mjs"
import { markupWriter } from "./markup.mjs"
import { decodePicture } from "./staging.mjs"
import { workspaceMedia } from "./workspace-media.mjs"

export function chatPictures(port, signal, verify, inspect, gallery) {
  function download(id, preview, deadline) {
    const url = "http://127.0.0.1:" + port + "/v1/files/" + encodeURIComponent(id)
    return fetch(url + (preview ? "?preview=1" : ""), {
      redirect: "error",
      signal: AbortSignal.any([signal, deadline])
    })
  }
  const pictures = new ChatPictures({
    documents: !!gallery,
    botMedia: gallery?.botMedia,
    verify,
    inspect,
    download(id, deadline = AbortSignal.timeout(12000)) {
      return download(id, false, deadline)
    }
  })
  const media =
    gallery && workspaceMedia(gallery.context, gallery.get, download, (key) => pictures.video(key))
  const transfers = gallery && chatTransfers(pictures, download, signal)
  const original = (token) => (media?.has(token) ? media.original(token) : pictures.read(token))
  const thumbnail = (token) =>
    media?.has(token) ? media.thumbnail(token) : pictures.thumbnail(token)
  async function picture(token) {
    const data = await original(token)
    const result = await decodePicture(data)
    await verify()
    return result
  }
  return {
    media,
    markup: markupWriter((token) => pictures.markupSource(token), verify),
    offer: pictures.offer.bind(pictures),
    async close() {
      media?.video.close()
      await transfers?.close()
    },
    callbacks: { picture, video: media?.video, thumbnail, original, chatFile: transfers?.request }
  }
}

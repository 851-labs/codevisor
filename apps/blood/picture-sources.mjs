import { ChatPictures } from "./chat-pictures.mjs"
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
  const media = gallery && workspaceMedia(gallery.context, gallery.get, download)
  const pictures = new ChatPictures({
    verify,
    inspect,
    download(id, deadline = AbortSignal.timeout(12000)) {
      return download(id, false, deadline)
    }
  })
  const original = (token) => (media?.has(token) ? media.original(token) : pictures.read(token))
  return {
    media,
    offer: pictures.offer.bind(pictures),
    thumbnail: (token) => (media?.has(token) ? media.thumbnail(token) : pictures.thumbnail(token)),
    original,
    load: async (token) => {
      const data = await original(token)
      const result = await decodePicture(data)
      await verify()
      return result
    }
  }
}

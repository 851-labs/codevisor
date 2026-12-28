import { ChatPictures } from "./chat-pictures.mjs"
import { decodePicture } from "./staging.mjs"

export function chatPictures(port, signal, verify, inspect) {
  const pictures = new ChatPictures({
    verify,
    inspect,
    download(id, deadline = AbortSignal.timeout(12000)) {
      return fetch("http://127.0.0.1:" + port + "/v1/files/" + encodeURIComponent(id), {
        redirect: "error",
        signal: AbortSignal.any([signal, deadline])
      })
    }
  })
  return {
    offer: pictures.offer.bind(pictures),
    thumbnail: pictures.thumbnail.bind(pictures),
    original: pictures.read.bind(pictures),
    load: async (token) => {
      const data = await pictures.read(token)
      const result = await decodePicture(data)
      await verify()
      return result
    }
  }
}

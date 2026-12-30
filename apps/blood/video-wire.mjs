import { videoReader } from "./media-video.mjs"

const step = 512 * 1024
const packet = /^@media-video:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}):(0|[1-9]\d{0,8})$/

export function videoChannel(source) {
  const reader = videoReader(source)
  let pending

  function close() {
    pending = undefined
    reader.close()
  }

  function poll(request, key, offset) {
    if (pending && pending.request !== request) {
      close()
      if (offset !== 0) throw new Error("Stale video request")
    }
    if (!pending) {
      const job = { request }
      pending = job
      reader.read(key, offset).then(
        (bytes) => {
          job.bytes = bytes
        },
        () => {
          job.failed = true
        }
      )
    }
    if (pending.failed) {
      close()
      throw new Error("Video unavailable")
    }
    if (!pending.bytes) return undefined
    const bytes = pending.bytes
    pending = undefined
    return bytes
  }

  return { poll, close }
}

export function videoResponse(route, channel) {
  const header = Buffer.alloc(4)
  if (!channel) return [header]
  if (route === "@media-video:cancel") {
    channel.close()
    return [header]
  }
  const match = packet.exec(route)
  if (!match) return [header]
  const offset = Number(match[2])
  if (offset % step !== 0 || offset >= 500 * 1024 * 1024) return [header]
  try {
    const bytes = channel.poll(route, match[1], offset)
    if (bytes === undefined) {
      header.writeUInt32BE(0xffffffff)
      return [header]
    }
    if (!Buffer.isBuffer(bytes) || bytes.length > step || !bytes.length) return [header]
    header.writeUInt32BE(bytes.length)
    return [header, bytes]
  } catch {
    return [header]
  }
}

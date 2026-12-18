import { spawn } from "node:child_process"

import { windowsDesktopHelper } from "@codevisor/automation"
import ffmpeg from "ffmpeg-static"

type Listener = (packet: string) => void

export class WindowsAudio {
  private readonly listeners = new Set<Listener>()
  private close: (() => void) | undefined

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    this.close ??= startCapture(
      (message) => {
        for (const send of this.listeners) send(message)
      },
      () => {
        this.close = undefined
      }
    )
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.close?.()
    }
  }
}

const encoderArgs = [
  "-hide_banner",
  "-loglevel",
  "error",
  "-probesize",
  "64",
  "-analyzeduration",
  "1",
  "-f",
  "wav",
  "-i",
  "pipe:0",
  "-ar",
  "48000",
  "-ac",
  "2",
  "-c:a",
  "libopus",
  "-b:a",
  "128k",
  "-frame_duration",
  "20",
  "-page_duration",
  "20000",
  "-flush_packets",
  "1",
  "-f",
  "opus",
  "pipe:1"
]

const startCapture = (send: Listener, ended: () => void): (() => void) => {
  if (typeof ffmpeg !== "string") return ended
  const input = spawn(windowsDesktopHelper, ["audio"], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"]
  })
  const encoder = spawn(ffmpeg, encoderArgs, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"]
  })
  const opus = new OpusStream()
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    input.stdout.unpipe(encoder.stdin)
    input.stdin.end()
    encoder.stdin.end()
    input.kill()
    encoder.kill()
    ended()
  }
  for (const child of [input, encoder]) {
    child.once("error", close)
    child.once("close", close)
    child.stdin.once("error", close)
    child.stdout.once("error", close)
  }
  input.stdout.pipe(encoder.stdin)
  encoder.stdout.on("data", (bytes: Buffer) => {
    if (closed) return
    try {
      for (const packet of opus.push(bytes)) send(packet)
    } catch {
      close()
    }
  })
  return close
}

class OpusStream {
  private bytes = Buffer.alloc(0)
  private sequence = 0
  private headers = 2
  private readonly start = process.hrtime.bigint();

  *push(chunk: Buffer): Generator<string> {
    this.bytes = Buffer.concat([this.bytes, chunk])
    while (this.bytes.length >= 27) {
      if (this.bytes.toString("ascii", 0, 4) !== "OggS" || (this.bytes.readUInt8(5) & 1) !== 0) {
        throw new Error("Invalid Opus stream")
      }
      const body = 27 + this.bytes.readUInt8(26)
      if (this.bytes.length < body) return
      const segments = this.bytes.subarray(27, body)
      const size = segments.reduce((bytes, length) => bytes + length, body)
      if (this.bytes.length < size) return
      yield* this.packets(segments, body)
      this.bytes = this.bytes.subarray(size)
    }
  }

  private *packets(segments: Buffer, start: number): Generator<string> {
    let end = start
    for (const length of segments) {
      end += length
      if (length === 255) continue
      if (this.headers > 0) this.headers--
      else if (end > start) yield this.packet(this.bytes.subarray(start, end))
      start = end
    }
    if (end !== start) throw new Error("Incomplete Opus packet")
  }

  private packet(payload: Buffer): string {
    const header = Buffer.alloc(16)
    header[0] = 1
    header[1] = 2
    header.writeUInt32BE(this.sequence >>> 0, 2)
    header.writeBigUInt64BE(this.start + BigInt(this.sequence) * 20_000_000n, 6)
    header.writeUInt16BE(960, 14)
    this.sequence++
    return "audio:" + Buffer.concat([header, payload]).toString("base64")
  }
}

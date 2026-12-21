import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { inflateSync } from "node:zlib"

import ffmpeg from "ffmpeg-static"
import sharp from "sharp"
import { WebSocket, WebSocketServer } from "ws"

import { windowsDesktops } from "../../dist/desktop/windows-desktop.js"
import { spliceVNCSocket } from "../../dist/routes/screen-sharing-vnc.js"
import { ClipboardTransfer } from "../../dist/routes/vnc-clipboard.js"

const desktopViewer = (url) =>
  viewer(url.replace("http:", "ws:") + "/v1/screen-sharing/vnc/socket?displayId=vnc:screen")

export async function checkSharing(api, url, desktop, features, directory) {
  const request = {
    version: 1,
    operation: "capabilities",
    workspaceId: randomUUID(),
    paneId: randomUUID(),
    viewerId: randomUUID()
  }
  const reply = await api("screen-sharing", request)
  assert.equal(features.includes("screen-sharing-v1"), desktop)
  assert.equal(features.includes("computer-use-stream-v1"), desktop)
  if (!desktop) {
    assert.notEqual(reply.status, "available")
    console.log("Desktop sharing disabled by default")
    return
  }
  assert.equal(reply.status, "available")
  assert.equal(reply.controlLease, true)
  const missing = await api("screen-sharing", {
    ...request,
    displayId: "computer-use:" + randomUUID()
  })
  assert.equal(missing.reason, "nothing-to-view")
  assert.deepEqual(missing.displays, [])
  const [display] = reply.displays
  assert.equal(display.id, "vnc:screen")
  const first = await desktopViewer(url)
  try {
    assert.equal(first.width, display.width)
    assert.equal(first.height, display.height)
    await first.control()
    await first.frame()
    const second = await desktopViewer(url)
    try {
      await second.stream()
      await second.frame()
      if (reply.abilities?.includes("vnc-audio-v1")) await checkAudio(api, first, second, directory)
      await second.control()
      await until(() => first.notes.includes("revoked"), "control handoff")
      await checkClipboard(first, second, api)
    } finally {
      second.close()
    }
  } finally {
    first.close()
  }
  console.log("Screen frames, control handoff and Windows clipboard passed")
}

export async function checkHover(url, editor) {
  const target = await readFile(editor + ".target", "utf8")
  const [x, y] = target.split(" ").map(Number)
  const client = await desktopViewer(url)
  try {
    await client.control()
    assert.ok(!existsSync(editor + ".hovered"), "Pointer already over the test target")
    client.move(x, y)
    await until(() => existsSync(editor + ".hovered"), "a pointer update without a click")
  } finally {
    client.close()
  }
  console.log("Windows pointer hover passed")
}

export async function checkPreview(data, editor, image) {
  process.env.CODEVISOR_WINDOWS_DESKTOP = "1"
  const { desktops, makeComputerProvider } = windowsDesktops(data)
  const provider = makeComputerProvider()
  const sessionId = randomUUID()
  const displayId = "computer-use:" + sessionId
  const http = createServer()
  const server = new WebSocketServer({ noServer: true })
  try {
    const result = await provider.invoke({ sessionId }, "get_app_state", { app: editor })
    assert.ok(!result.isError, result.content[0].text)
    assert.ok(!("preview" in result))
    const preview = desktops.current(displayId)
    const offered = await preview.respond({ operation: "capabilities", displayId })
    assert.equal(offered.controlLease, false)
    assert.ok(!offered.abilities?.includes("vnc-audio-v1"))
    assert.deepEqual(
      offered.displays.map((d) => d.id),
      [displayId]
    )
    assert.deepEqual(desktops.current("computer-use:" + randomUUID()).displays, [])
    http.on("upgrade", (request, socket, head) => {
      const url = new URL(request.url, "http://127.0.0.1")
      spliceVNCSocket(preview.displays[0], url, request, socket, head, server)
    })
    http.listen(0, "127.0.0.1")
    await once(http, "listening")
    const client = await viewer(
      "ws://127.0.0.1:" + http.address().port + "/?displayId=" + displayId,
      true
    )
    try {
      assert.equal(client.width, image.width)
      assert.equal(client.height, image.height)
      client.attemptInput()
      await client.frame()
      assert.deepEqual(client.notes, [])
      assert.deepEqual(client.audio, [])
      const closed = client.closed()
      await provider.finishTurn(sessionId)
      await closed
      assert.deepEqual(desktops.current(displayId).displays, [])
    } finally {
      client.close()
    }
    console.log("Read-only window stream and end of turn passed")
  } finally {
    await provider.close()
    server.close()
    http.close()
  }
}

async function until(test, label) {
  const start = performance.now()
  while (!test()) {
    assert.ok(performance.now() - start < 12000, "Timed out waiting for " + label)
    await delay(25)
  }
}

async function checkAudio(api, first, second, directory) {
  assert.deepEqual(first.audio, [])
  const file = join(directory, "silence.wav")
  execFileSync(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "anullsrc", "-t", "1.5", file], {
    windowsHide: true
  })
  first.listen(true)
  const played = await api("exec", {
    command:
      "(New-Object System.Media.SoundPlayer '" + file.replaceAll("'", "''") + "').PlaySync()",
    timeout: 25000
  })
  assert.ok(!played.timedOut, "Timed out playing the Windows test sound")
  assert.equal(played.exitCode, 0, played.output)
  await until(() => first.audio.length >= 4, "audio packets")
  first.listen(false)
  assert.deepEqual(second.audio, [])
  for (const [index, packet] of first.audio.entries()) {
    assert.ok(packet.length > 16 && packet.length <= 4096)
    assert.equal(packet.readUInt16BE(), 0x0102)
    assert.equal(packet.readUInt32BE(2), index)
    assert.equal(
      packet.readBigUInt64BE(6) - first.audio[0].readBigUInt64BE(6),
      BigInt(index) * 20_000_000n
    )
    assert.equal(packet.readUInt16BE(14), 960)
  }
  console.log("Windows system audio reached the subscribed viewer only")
}

async function viewer(url, preview = false) {
  const socket = new WebSocket(url)
  const notes = []
  const audio = []
  const received = []
  const errors = []
  let buffer = Buffer.alloc(0)
  const send = (frame) => socket.send(JSON.stringify(frame))
  const transmit = (message) => {
    send({ type: "clipboard", version: 1, message })
    return true
  }
  const transfer = new ClipboardTransfer({
    send: transmit,
    now: () => performance.now(),
    canReceiveUnsolicited: () => true,
    read: async () => [],
    write: async (content) => {
      received.push(content[0])
    },
    onFinished: (error) => {
      if (error) errors.push(error)
    }
  })
  socket.on("message", (bytes, binary) => {
    assert.ok(Buffer.isBuffer(bytes))
    if (binary) {
      buffer = Buffer.concat([buffer, bytes])
      return
    }
    const text = bytes.toString()
    if (text.startsWith("audio:")) audio.push(Buffer.from(text.slice(6), "base64"))
    else {
      const note = JSON.parse(text)
      if (note.type === "clipboard") transfer.receive(note.message)
      else notes.push(note.type)
    }
  })
  const take = async (count) => {
    await until(() => buffer.length >= count, "RFB response")
    const chunk = buffer.subarray(0, count)
    buffer = buffer.subarray(count)
    return chunk
  }
  const write = (bytes) => socket.send(Buffer.from(bytes))
  try {
    await once(socket, "open", { signal: AbortSignal.timeout(10000) })
    const version = await take(12)
    assert.equal(version.toString(), "RFB 003.008\n")
    write(version)
    assert.deepEqual(await take(2), Buffer.from([1, 1]))
    write([1])
    assert.equal((await take(4)).readUInt32BE(), 0)
    write([1])
    const header = await take(24)
    const w = header.readUInt16BE(),
      h = header.readUInt16BE(2)
    assert.ok(w > 0 && h > 0)
    await take(header.readUInt32BE(20))
    write([0, 0, 0, 0, ...header.subarray(4, 20)])
    if (preview) write([2, 0, 0, 1, 0, 0, 0, 7])
    else write([2, 0, 0, 3, 0, 0, 0, 7, 255, 255, 255, 17, 255, 255, 255, 24])
    const area = [0, 0, 0, 0, w >> 8, w, h >> 8, h]
    const readFrame = async (full) => {
      const count = (await take(3)).readUInt16BE(1)
      assert.ok(count > 0)
      let pixels = 0
      let shape = false
      for (let i = 0; i < count; i++) {
        const rect = await take(12)
        const encoding = rect.readInt32BE(8)
        if (encoding === -239) {
          const width = rect.readUInt16BE(4)
          const height = rect.readUInt16BE(6)
          assert.ok(width <= 256 && height <= 256)
          const image = await take(width * height * 4 + Math.ceil(width / 8) * height)
          if (image.length > 0) assert.ok(image.subarray(width * height * 4).some(Boolean))
          shape = true
        } else if (encoding === -232) {
          assert.ok(rect.readUInt16BE(0) < w && rect.readUInt16BE(2) < h)
        } else pixels += await tightRectangle(take, rect)
      }
      if (full) {
        assert.equal(shape, !preview)
        assert.equal(pixels, w * h)
      }
    }
    const stream = async () => {
      const encodings = [7, -239, -232, -312, -313]
      const message = Buffer.alloc(4 + 4 * encodings.length)
      message[0] = 2
      message.writeUInt16BE(encodings.length, 2)
      for (const [index, value] of encodings.entries()) message.writeInt32BE(value, 4 + 4 * index)
      write(message)
      assert.deepEqual(await take(10), Buffer.from([248, 0, 0, 0, 128, 0, 0, 0, 0, 150]))
      write([248, 0, 0, 0, 0, 0, 0, 0, 0])
      write([150, 1, ...area])
      let frames = 0
      let confirmed = false
      let probeAfterFeedbackTimeout
      try {
        for (;;) {
          const type = (await take(1))[0]
          if (type === 150) break
          if (type === 248) {
            assert.deepEqual(await take(9), Buffer.from([0, 0, 0, 0, 0, 0, 0, 1, 42]))
            confirmed = true
            write([150, 0, ...area])
            continue
          }
          assert.equal(type, 0)
          await readFrame(frames === 0)
          const fence = await take(9)
          assert.equal(fence[0], 248)
          assert.equal(fence.readUInt32BE(4), 0x80000001)
          assert.equal(fence[8], 8)
          const id = await take(8)
          if (++frames === 1) {
            write([3, 0, 0, 0, 0, 0, 0, 1, 0, 1])
            continue
          }
          write([248, 0, 0, 0, 0, 0, 0, 1, 8, ...id])
          if (frames === 2) {
            probeAfterFeedbackTimeout = setTimeout(
              () => write([248, 0, 0, 0, 128, 0, 0, 0, 1, 42]),
              5250
            )
          }
        }
      } finally {
        clearTimeout(probeAfterFeedbackTimeout)
      }
      assert.ok(confirmed, "Missed frame acknowledgment stopped continuous updates")
    }
    if (!preview) await until(() => notes.includes("clipboard-host"), "clipboard host")
    return {
      width: w,
      height: h,
      notes,
      audio,
      listen: (enabled) => socket.send(enabled ? "audio:subscribe" : "audio:unsubscribe"),
      received,
      errors,
      closed: () => once(socket, "close", { signal: AbortSignal.timeout(10000) }),
      move: (x, y) => write([5, 0, x >> 8, x, y >> 8, y]),
      attemptInput: () => {
        socket.send("audio:subscribe")
        send({ type: "request", name: "Windows Test" })
        write([4, 1, 0, 0, 0, 0, 0, 97, 4, 0, 0, 0, 0, 0, 0, 97])
        write([6, 0, 0, 0, 0, 0, 0, 1, 65])
      },
      stream,
      frame: async () => {
        write([3, 0, ...area])
        assert.equal((await take(1))[0], 0)
        await readFrame(true)
      },
      control: async () => {
        send({ type: "request", name: "Windows Test" })
        await until(() => notes.includes("granted"), "control lease")
      },
      share: () => send({ type: "clipboard-viewer", sharing: true }),
      write: async (item) => {
        transfer.sendContent([item])
        await until(() => !transfer.busy, "clipboard transfer")
      },
      read: async () => {
        const index = received.length
        transmit({ read: { id: randomUUID() } })
        await until(() => received.length > index, "clipboard read")
        return received[index]
      },
      close: () => socket.close()
    }
  } catch (error) {
    socket.terminate()
    throw error
  }
}

async function tightRectangle(take, rect) {
  assert.equal(rect.readUInt32BE(8), 7)
  const width = rect.readUInt16BE(4)
  const height = rect.readUInt16BE(6)
  const control = (await take(1))[0]
  if (control === 0x80) {
    await take(3)
  } else if (control === 0x41) {
    const header = await take(2)
    assert.equal(header[0], 1)
    const colors = header[1] + 1
    await take(3 * colors)
    const expected = (colors === 2 ? Math.ceil(width / 8) : width) * height
    let indices
    if (expected < 12) indices = await take(expected)
    else indices = inflateSync(await compactBytes(take))
    assert.equal(indices.length, expected)
    if (colors > 2) assert.ok(indices.every((index) => index < colors))
  } else {
    assert.equal(control, 0x90)
    const image = await sharp(await compactBytes(take))
      .raw()
      .toBuffer({ resolveWithObject: true })
    assert.equal(image.info.width, width)
    assert.equal(image.info.height, height)
  }
  return width * height
}

async function compactBytes(take) {
  let length = (await take(1))[0]
  if (length & 128) {
    const byte = (await take(1))[0]
    length = (length & 127) | ((byte & 127) << 7)
    if (byte & 128) length |= (await take(1))[0] << 14
  }
  return take(length)
}

async function checkClipboard(first, second, api) {
  const item = [
    { type: "public.utf8-plain-text", data: Buffer.from("Windows ✓") },
    { type: "public.html", data: Buffer.from("<b>Windows ✓</b>") }
  ]
  await first.write(item)
  assert.equal(first.errors.length, 1)
  second.share()
  await second.write(item)
  assert.deepEqual(second.errors, [])
  await delay(600)
  assert.equal(second.received.length, 0)
  assert.deepEqual(await second.read(), item)
  const copy = await api("exec", { command: "Set-Clipboard -Value WindowsTest", timeout: 5000 })
  assert.equal(copy.exitCode, 0)
  await until(() => second.received.length === 2, "Windows clipboard change")
  assert.equal(second.received[1][0].data.toString(), "WindowsTest")
}

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import ffmpeg from "ffmpeg-static"
import sharp from "sharp"
import { WebSocket, WebSocketServer } from "ws"

import { windowsDesktops } from "../../dist/desktop/windows-desktop.js"
import { spliceVNCSocket } from "../../dist/routes/screen-sharing-vnc.js"
import { ClipboardTransfer } from "../../dist/routes/vnc-clipboard.js"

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
  const endpoint =
    url.replace("http:", "ws:") + "/v1/screen-sharing/vnc/socket?displayId=" + display.id
  const first = await viewer(endpoint)
  try {
    assert.equal(first.width, display.width)
    assert.equal(first.height, display.height)
    await first.control()
    await first.frame()
    const second = await viewer(endpoint)
    try {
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
      attemptInput: () => {
        socket.send("audio:subscribe")
        send({ type: "request", name: "Windows Test" })
        write([4, 1, 0, 0, 0, 0, 0, 97, 4, 0, 0, 0, 0, 0, 0, 97])
        write([6, 0, 0, 0, 0, 0, 0, 1, 65])
      },
      frame: async () => {
        write([3, 0, 0, 0, 0, 0, w >> 8, w, h >> 8, h])
        const count = (await take(4)).readUInt16BE(2)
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
          } else pixels += await jpegRectangle(take, rect)
        }
        assert.equal(shape, !preview)
        assert.equal(pixels, w * h)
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

async function jpegRectangle(take, rect) {
  assert.equal(rect.readUInt32BE(8), 7)
  assert.equal((await take(1))[0], 0x90)
  let length = (await take(1))[0]
  if (length & 128) {
    const byte = (await take(1))[0]
    length = (length & 127) | ((byte & 127) << 7)
    if (byte & 128) length |= (await take(1))[0] << 14
  }
  const image = await sharp(await take(length))
    .raw()
    .toBuffer({ resolveWithObject: true })
  assert.equal(image.info.width, rect.readUInt16BE(4))
  assert.equal(image.info.height, rect.readUInt16BE(6))
  return image.info.width * image.info.height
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

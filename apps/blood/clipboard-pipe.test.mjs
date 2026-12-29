import assert from "node:assert/strict"
import { once } from "node:events"
import { PassThrough, Readable, Writable } from "node:stream"
import { test } from "node:test"

import { serveReader } from "./reader.mjs"

const launch = '{"navigation":{}}'
const limit = 32 * 1024 * 1024
const asset = { id: "first", name: "Pasted image.png", width: 1, height: 1, rgba: "/wAA/w==" }
const staged = { route: "@stage", ok: true, asset }
const failed = { route: "@stage", ok: false }
const sidebar = { route: "@sidebar", ok: true }
const preference = '@preferences:{"key":"appearance","value":"dark"}'
const commands = Buffer.from("@preferences:{}\n@archive:{}\n@stage-png:1\nx@sidebar\n")

function frame(bytes) {
  return Buffer.concat([Buffer.from("@stage-png:" + bytes.length + "\n"), bytes])
}

function reader(t, options = {}) {
  const incoming = options.incoming ?? new PassThrough()
  const calls = []
  const received = []
  let holdReply = options.holdReply
  const outgoing = new Writable({
    highWaterMark: 1,
    write(bytes, _encoding, done) {
      received.push(bytes)
      if (holdReply && Buffer.concat(received).includes(10, launch.length + 1)) {
        holdReply.resolve(done)
        holdReply = undefined
      } else done()
    }
  })
  t.after(() => {
    incoming.destroy()
    outgoing.destroy()
  })

  function open(route) {
    calls.push(route)
    return { route, ok: true }
  }

  const files = {
    async stagePng(bytes) {
      calls.push(bytes)
      assert.equal(this, files)
      return options.stagePng ? options.stagePng(bytes) : { ...asset }
    },
    async release(id) {
      calls.push({ release: id })
    }
  }
  const callbacks = {
    files: options.noFiles ? undefined : files,
    offline: options.offline,
    archive(line) {
      calls.push(line)
      return { route: "@archive", ok: true }
    },
    preferences(line) {
      calls.push(line)
      return { route: "@preferences", ok: true }
    }
  }
  const reading = serveReader(launch, open, callbacks, incoming, outgoing)

  function replies() {
    const lines = Buffer.concat(received).toString().split("\n")
    assert.equal(lines.shift(), launch)
    assert.equal(lines.pop(), "")
    return lines.map((line) => JSON.parse(line))
  }

  return { incoming, outgoing, reading, calls, replies }
}

test("a byte at a time preserves binary PNG data and ignores embedded requests", async (t) => {
  const body = Buffer.concat([
    Buffer.from("89504e470d0a1a0a00ff", "hex"),
    commands,
    Buffer.of(13, 0, 10, 255)
  ])
  const bytes = Buffer.concat([Buffer.from("@sidebar\n"), frame(body)])
  const incoming = Readable.from(Array.from(bytes, (byte) => Buffer.of(byte)))
  const pipe = reader(t, { incoming })
  await pipe.reading
  assert.deepEqual(pipe.calls, ["@sidebar", body])
  assert.deepEqual(pipe.replies(), [sidebar, staged])
  assert.equal(pipe.outgoing.writable, true)
})

test("the final byte triggers a reply before any delimiter, next request or EOF", async (t) => {
  const holdReply = Promise.withResolvers()
  const pipe = reader(t, { holdReply })
  pipe.incoming.write("@stage-png:1\n")
  pipe.incoming.write(Buffer.of(0))
  const finish = await Promise.race([holdReply.promise, pipe.reading])
  assert.equal(typeof finish, "function")
  assert.deepEqual(pipe.calls, [Buffer.of(0)])
  assert.deepEqual(pipe.replies(), [staged])
  pipe.incoming.end(frame(Buffer.of(10)))
  finish()
  await pipe.reading
  assert.deepEqual(pipe.calls, [Buffer.of(0), Buffer.of(10)])
  assert.deepEqual(pipe.replies(), [staged, staged])
})

test("text resumes at the first byte after the image, including legacy staging", async (t) => {
  const body = Buffer.concat([commands, Buffer.of(255, 13)])
  const release = '@stage:{"path":"","release":"first"}\r\n'
  const text = Buffer.from(release + "@sidebar\n")
  const pipe = reader(t)
  pipe.incoming.end(Buffer.concat([frame(body), text]))
  await pipe.reading
  assert.deepEqual(pipe.calls, [body, { release: "first" }, "@sidebar"])
  assert.deepEqual(pipe.replies(), [staged, { route: "@stage", ok: true }, sidebar])
})

for (const { mode, options } of [
  { mode: "an offline reader", options: { offline: true } },
  { mode: "a reader without files", options: { noFiles: true } }
]) {
  test(mode + " consumes the image without staging or running embedded commands", async (t) => {
    const pipe = reader(t, options)
    const body = Buffer.concat([commands, Buffer.of(0, 255)])
    pipe.incoming.write(frame(body).subarray(0, -1))
    pipe.incoming.end(Buffer.concat([Buffer.of(255), Buffer.from(preference + "\n")]))
    await pipe.reading
    assert.deepEqual(pipe.calls, [preference])
    assert.deepEqual(pipe.replies(), [failed, { route: "@preferences", ok: true }])
    assert.equal(pipe.outgoing.writable, true)
  })
}

test("a rejected image and an oversized asset each give one bounded failure reply", async (t) => {
  const pipe = reader(t, {
    async stagePng(bytes) {
      if (bytes[0] === 1) throw new Error("invalid PNG")
      return { ...asset, rgba: "a".repeat(1024 * 1024) }
    }
  })
  const images = [frame(Buffer.of(1)), frame(Buffer.of(2))]
  pipe.incoming.end(Buffer.concat([...images, Buffer.from("@sidebar\n")]))
  await pipe.reading
  assert.deepEqual(pipe.calls, [Buffer.of(1), Buffer.of(2), "@sidebar"])
  assert.deepEqual(pipe.replies(), [failed, failed, sidebar])
})

test("exactly 32 MiB can cross the text limit without losing the following request", async (t) => {
  const body = Buffer.alloc(limit, 255)
  body[0] = 0
  body[limit - 1] = 13
  const incoming = Readable.from([
    Buffer.from("@stage-png:33554432\n"),
    body.subarray(0, -1),
    Buffer.from("\r@sidebar\n")
  ])
  const pipe = reader(t, { incoming })
  await pipe.reading
  assert.equal(pipe.calls.length, 2)
  assert.ok(Buffer.isBuffer(pipe.calls[0]))
  assert.ok(pipe.calls[0].equals(body))
  assert.equal(pipe.calls[1], "@sidebar")
  assert.deepEqual(pipe.replies(), [staged, sidebar])
})

test("invalid headers disconnect without dispatching buffered requests", async (t) => {
  const sizes = ["", "0", "01", "-1", "+1", " 1", "1 ", "1\r", "1.0", "1e0", "0x1", "1:2", "1\0"]
  const headers = [
    "@stage-png",
    ...sizes.map((size) => "@stage-png:" + size),
    "@stage-png:１",
    "@stage-png:" + (limit + 1),
    "@stage-png:4294967297",
    "@stage-png:" + "9".repeat(100)
  ]
  for (const header of headers) {
    const pipe = reader(t)
    pipe.incoming.write(Buffer.concat([Buffer.from(header + "\n"), commands]))
    await pipe.reading
    assert.equal(pipe.outgoing.writable, false, JSON.stringify(header))
    assert.deepEqual(pipe.calls, [], JSON.stringify(header))
    assert.deepEqual(pipe.replies(), [], JSON.stringify(header))
  }
})

test("EOF in a header or payload disconnects without interpreting a partial image", async (t) => {
  for (const tail of [
    Buffer.from("@stage-png:1"),
    Buffer.from("@stage-png:1\n"),
    Buffer.concat([Buffer.from("@stage-png:" + (commands.length + 1) + "\n"), commands])
  ]) {
    const pipe = reader(t)
    pipe.incoming.write("@sidebar\n")
    pipe.incoming.end(tail)
    await pipe.reading
    assert.deepEqual(pipe.calls, ["@sidebar"])
    assert.deepEqual(pipe.replies(), [sidebar])
    assert.equal(pipe.outgoing.writable, false)
  }
})

test("a partial image stays local to its pipe and is discarded on output loss", async (t) => {
  const partial = reader(t)
  const delivered = once(partial.incoming, "data")
  partial.incoming.write(frame(commands).subarray(0, -1))
  await delivered

  const other = reader(t)
  other.incoming.end(frame(Buffer.of(42)))
  await other.reading
  assert.deepEqual(other.calls, [Buffer.of(42)])
  assert.deepEqual(other.replies(), [staged])

  assert.equal(partial.outgoing.writable, true)
  partial.outgoing.destroy()
  await partial.reading
  assert.deepEqual(partial.calls, [])
  assert.deepEqual(partial.replies(), [])
  assert.equal(partial.incoming.listenerCount("data"), 0)
})

const first = Buffer.of(255, 10)
const second = Buffer.of(0, 13)
const batch = Buffer.concat([frame(first), frame(second), Buffer.from("@sidebar\n")])
const nextAsset = { ...asset, id: "second" }

async function pendingPaste(t) {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  t.after(() => release.resolve(asset))
  let count = 0
  const pipe = reader(t, {
    stagePng() {
      if (++count > 1) return nextAsset
      entered.resolve()
      return release.promise
    }
  })
  pipe.incoming.write(batch)
  await Promise.race([entered.promise, pipe.reading])
  assert.deepEqual(pipe.calls, [first])
  return { ...pipe, release }
}

test("clean EOF drains queued images and text in order behind an outstanding paste", async (t) => {
  const pipe = await pendingPaste(t)
  const ended = once(pipe.incoming, "end")
  pipe.incoming.end()
  await ended
  assert.deepEqual(pipe.calls, [first])
  assert.deepEqual(pipe.replies(), [])
  pipe.release.resolve(asset)
  await pipe.reading
  assert.deepEqual(pipe.calls, [first, second, "@sidebar"])
  assert.deepEqual(pipe.replies(), [staged, { ...staged, asset: nextAsset }, sidebar])
  assert.equal(pipe.outgoing.writable, true)
})

test("a failed stage reply under backpressure prevents the next paste", async (t) => {
  const holdReply = Promise.withResolvers()
  const pipe = reader(t, { holdReply })
  pipe.incoming.end(batch)
  const finish = await Promise.race([holdReply.promise, pipe.reading])
  assert.equal(typeof finish, "function")
  assert.deepEqual(pipe.calls, [first])
  assert.deepEqual(pipe.replies(), [staged])
  finish(Object.assign(new Error("closed"), { code: "EPIPE" }))
  await pipe.reading
  assert.deepEqual(pipe.calls, [first])
  assert.equal(pipe.outgoing.listenerCount("error"), 0)
})

for (const side of ["incoming", "outgoing"]) {
  test(side + " disconnect interrupts staging and discards buffered requests", async (t) => {
    const pipe = await pendingPaste(t)
    pipe[side].destroy()
    await pipe.reading
    if (side === "incoming") pipe.release.resolve(asset)
    else pipe.release.reject(new Error("late failure"))
    assert.deepEqual(pipe.calls, [first])
    assert.deepEqual(pipe.replies(), [])
    assert.equal(pipe.incoming.listenerCount("data"), 0)
    assert.equal(pipe.outgoing.listenerCount("error"), 0)
  })
}

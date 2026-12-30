import assert from "node:assert/strict"
import { PassThrough } from "node:stream"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { serveReader } from "./reader.mjs"
import { videoResponse, videoChannel } from "./video-wire.mjs"

const key = "fedcb987-155d-4eff-a3b5-09ae7bded4c0"
const route = "@media-video:" + key + ":0"
const waiting = Buffer.from([255, 255, 255, 255])
const empty = Buffer.alloc(4)

test("video readers poll a single outstanding transfer without blocking the private pipe", async () => {
  const gate = Promise.withResolvers()
  let checks = 0
  let downloads = 0
  const movie = Buffer.from(
    "000000146674797069736f6d0000000069736f6d0000000c6d64617400ff0a0d",
    "hex"
  )
  const video = videoChannel({
    verify: async (id) => {
      assert.equal(id, key)
      checks++
      return {
        fileId: "movie",
        kind: "file",
        name: "Example.mp4",
        mimeType: "video/mp4",
        sizeBytes: movie.length
      }
    },
    download: async () => {
      downloads++
      await gate.promise
      return new Response(movie, {
        headers: { "Content-Type": "video/mp4", "Content-Length": String(movie.length) }
      })
    }
  })
  const incoming = new PassThrough()
  const outgoing = new PassThrough()
  const packets = []
  outgoing.on("data", (value) => packets.push(value))
  const job = serveReader("{}", async () => assert.fail(), { video }, incoming, outgoing)
  incoming.write(route + "\n" + route + "\n")
  await setImmediate()
  assert.equal(downloads, 1)
  assert.deepEqual(Buffer.concat(packets), Buffer.concat([Buffer.from("{}\n"), waiting, waiting]))
  packets.length = 0
  gate.resolve()
  await setImmediate()
  incoming.end(route + "\n@media-video:cancel\n")
  await job
  assert.equal(downloads, 1)
  assert.equal(checks, 2)
  assert.deepEqual(
    Buffer.concat(packets),
    Buffer.concat([Buffer.from([0, 0, 0, movie.length]), movie, empty])
  )
})

test("closing a pending video stops the old transfer and refuses out-of-sequence reads", async () => {
  let stopped
  const video = videoChannel({
    verify: async () => ({
      fileId: "movie",
      kind: "file",
      name: "Example.mp4",
      mimeType: "video/mp4",
      sizeBytes: 640000
    }),
    download: (_, __, signal) =>
      new Promise((resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            stopped = true
            reject(new Error("cancelled"))
          },
          { once: true }
        )
      })
  })
  assert.deepEqual(videoResponse(route, video), [waiting])
  await setImmediate()
  assert.deepEqual(videoResponse("@media-video:cancel", video), [empty])
  assert.ok(stopped)
  const next = "@media-video:" + key + ":524288"
  assert.deepEqual(videoResponse(next, video), [waiting])
  await setImmediate()
  assert.deepEqual(videoResponse(next, video), [empty])
})

test("invalid video requests receive the failure header with no reader calls", () => {
  let calls = 0
  const video = {
    poll() {
      calls++
    },
    close() {
      calls++
    }
  }
  assert.deepEqual(videoResponse(route), [empty])
  for (const value of [
    "",
    route + "0",
    route + "/..",
    route + "?test",
    "@media-video:/unexpected:0",
    "@media-video:" + key + ":1",
    "@media-video:" + key + ":524288000"
  ]) {
    assert.deepEqual(videoResponse(value, video), [empty])
  }
  assert.equal(calls, 0)
})

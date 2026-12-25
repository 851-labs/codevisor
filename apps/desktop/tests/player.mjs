import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { runInNewContext } from "node:vm"

import { videoFrame } from "../crates/media/src/preview/video/frame.mjs"

const preview = new URL("../crates/media/src/preview/", import.meta.url)
const script = readFileSync(new URL("player.js", preview), "utf8")
const template = readFileSync(new URL("local.rs", preview), "utf8")

test("the offline media player only admits the bundled feedback script", () => {
  const hash = createHash("sha256").update(script).digest("base64")
  assert.equal(template.match(/script-src ([^"]+)"/)?.[1], "'sha256-" + hash + "'")
  assert.ok(template.includes("<script>{script}</script>"))
})

test("playable media keeps controls and both early and late errors show recovery", () => {
  for (const error of [null, { code: 4 }]) {
    const status = { hidden: true }
    let fail
    const media = {
      hidden: false,
      error,
      addEventListener(event, listener) {
        assert.equal(event, "error")
        fail = listener
      }
    }
    const document = {
      querySelector(selector) {
        if (selector === "video, audio") return media
        assert.equal(selector, "[role=status]")
        return status
      }
    }
    runInNewContext(script, { document })
    assert.equal(media.hidden, !!error)
    assert.equal(status.hidden, !error)
    fail()
    assert.equal(media.hidden, true)
    assert.equal(status.hidden, false)
  }
})

function playback(VideoFrame) {
  const events = new EventTarget()
  const video = {
    addEventListener: events.addEventListener.bind(events),
    emit: (name) => events.dispatchEvent(new Event(name)),
    currentSrc: "file:///clip.webm",
    src: "file:///clip.webm",
    videoWidth: 3840,
    videoHeight: 2160,
    duration: 10,
    readyState: 3,
    currentTime: 2,
    pause() {
      this.paused = true
    }
  }
  const draws = []
  const document = {
    defaultView: { VideoFrame },
    querySelector() {
      return video
    },
    createElement(tag) {
      assert.equal(tag, "canvas")
      return {
        getContext() {
          return { drawImage: (...args) => draws.push(args) }
        },
        toDataURL() {
          return "data:image/png;base64,AQ=="
        }
      }
    }
  }
  return { video, draws, query: (action, seconds) => videoFrame(document, action, seconds) }
}

test("a readiness probe leaves playback alone and a capture freezes only the video", () => {
  const { video, draws, query } = playback()
  assert.equal(query("probe"), "ready")
  assert.equal(video.paused, undefined)
  assert.equal(query("pause"), "wait")
  video.emit("seeked")
  assert.equal(query("read").at, 2)
  assert.equal(video.paused, true)
  assert.deepEqual(draws, [
    [video, 0, 0, 1, 1],
    [video, 0, 0, 2048, 1152]
  ])
})

test("scrubbing never captures a frame from before the requested seek", () => {
  const { video, draws, query } = playback()
  assert.equal(query("seek", 7.25), "wait")
  video.seeking = true
  assert.equal(query("read"), "wait")
  video.seeking = false
  video.readyState = 1
  assert.equal(query("read"), "wait")
  assert.equal(draws.length, 0)
  video.readyState = 2
  assert.equal(query("read"), "wait")
  video.emit("seeked")
  assert.equal(query("read").at, 7.25)
  assert.equal(query("restore", 2), "wait")
  assert.equal(video.currentTime, 2)
})

test("failed, substituted and unreadable media never produce a capture", () => {
  for (const change of [
    { error: {} },
    { currentSrc: "file:///other.webm" },
    { srcObject: {} },
    { duration: Infinity },
    { videoWidth: 0 }
  ]) {
    const { video, draws, query } = playback()
    Object.assign(video, change)
    assert.equal(query("pause"), "failed")
    assert.equal(draws.length, 0)
  }
})

test("the frozen frame uses its presentation timestamp when the player clock lags", () => {
  const { video, query } = playback()
  let next
  video.requestVideoFrameCallback = (callback) => {
    next = callback
  }
  query("probe")
  assert.ok(next, "observe frames before starting playback")
  next(0, { mediaTime: 2.3 })
  assert.equal(query("pause"), "wait")
  video.emit("seeked")
  assert.equal(query("read").at, 2.3)
  video.emit("seeking")
  video.currentTime = 8
  assert.equal(query("read"), "wait")
  assert.equal(query("pause"), "wait")
  video.emit("seeked")
  assert.equal(query("read").at, 8)
})

test("a final frame after pause supplies both the painted pixels and their timestamp", () => {
  let closed = false
  class Frozen {
    timestamp = 1_500_000
    close() {
      closed = true
    }
  }
  const { video, draws, query } = playback(Frozen)
  video.currentTime = 1.403
  video.paused = false
  assert.equal(query("pause"), "wait")
  const result = query("read")
  assert.equal(result.at, 1.5)
  assert.equal(result.clock, 1.403)
  assert.equal(draws[0][0] instanceof Frozen, true)
  assert.equal(closed, true)
})

test("seeking back after the last frame restarts decoding without resuming playback", () => {
  const { video, query } = playback()
  video.currentTime = 10
  video.ended = true
  video.load = () => {
    video.ended = false
    video.readyState = 0
    video.currentTime = 0
  }
  assert.equal(query("seek", 1.8), "wait")
  assert.equal(query("read"), "wait")
  video.readyState = 3
  video.emit("seeked")
  assert.equal(query("read").at, 1.8)
  assert.equal(video.paused, true)
})

test("the seek clock cannot release a stale decoded image during rapid scrubbing", () => {
  let decoded = 1_300_000
  class Sample {
    timestamp = decoded
    duration = 100_000
    close() {}
  }
  const { video, draws, query } = playback(Sample)
  assert.equal(query("seek", 4.33), "wait")
  video.emit("seeked")
  assert.equal(query("read", 4.33), "wait")
  assert.equal(draws.length, 0)
  decoded = 4_300_000
  assert.equal(query("read", 4.33).at, 4.3)
})

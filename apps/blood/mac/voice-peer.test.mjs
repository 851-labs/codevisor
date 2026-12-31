import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate as nextTurn } from "node:timers/promises"
import { Script } from "node:vm"

import { installVoicePeer } from "./voice-peer.mjs"

const injection = new Script(`(${installVoicePeer.toString()})(page)`)
const offer = { type: "offer", sdp: "draft" }
const live = { type: "live" }
const silent = { type: "level", local: 0, remote: 0 }

class Events extends EventTarget {
  emit(type, fields) {
    this.dispatchEvent(Object.assign(new Event(type), fields))
  }
}

class Track extends Events {
  kind = "audio"
  enabled = true
  stops = 0
  stop() {
    this.stops++
  }
}

class Transport extends Events {
  closes = 0
  close() {
    this.closes++
    this.emit("close")
  }
}

class Stream {
  constructor(tracks) {
    this.tracks = tracks
  }
  getTracks() {
    return this.tracks
  }
}

function clock() {
  const pending = new Map()
  let now = 0
  let id = 0
  return {
    pending,
    setTimeout(action, delay) {
      pending.set(++id, { action, due: now + delay })
      return id
    },
    clearTimeout(key) {
      pending.delete(key)
    },
    tick(elapsed) {
      now += elapsed
      for (const [key, { action, due }] of pending) {
        if (due > now) continue
        pending.delete(key)
        action()
      }
    }
  }
}

class Peer extends Transport {
  iceGatheringState = "complete"
  connectionState = "new"
  events = new Transport()
  answers = []
  stats = []
  addTrack(track, source) {
    this.sender = { track, source }
  }
  createDataChannel(label) {
    this.label = label
    return this.events
  }
  async createOffer() {
    this.negotiation = { sender: this.sender, label: this.label }
    return { ...offer }
  }
  async setLocalDescription(description) {
    this.localDescription = description
  }
  async setRemoteDescription(description) {
    this.answers.push(structuredClone(description))
  }
  async getStats() {
    return new Map(this.stats.entries())
  }
  change(state) {
    this.connectionState = state
    this.emit("connectionstatechange")
  }
}

class Speaker extends Events {
  playing = false
  async play() {
    this.playing = true
  }
  pause() {
    this.playing = false
  }
}

function fixture() {
  const time = clock()
  const log = { messages: [], requests: [], configurations: [] }
  const microphone = new Track()
  const stream = new Stream([microphone])
  const audio = new Speaker()
  const peer = new Peer()
  const mediaDevices = {
    async getUserMedia(constraints) {
      log.requests.push(structuredClone(constraints))
      return stream
    }
  }
  const voice = {
    messages: log.messages,
    postMessage(message) {
      this.messages.push(structuredClone(message))
    }
  }
  const page = {
    ...time,
    TextDecoder,
    MediaStream: Stream,
    RTCPeerConnection: function (configuration) {
      log.configurations.push(structuredClone(configuration))
      return peer
    },
    document: {
      createElement(tag) {
        if (tag === "audio") return audio
        throw new Error("Unexpected element")
      }
    },
    navigator: { mediaDevices },
    webkit: { messageHandlers: { voice } }
  }
  injection.runInNewContext({ page }, { contextCodeGeneration: { strings: false, wasm: false } })
  const call = page.bloodCall
  async function start() {
    assert.equal(call.start(), undefined)
    await nextTurn()
    assert.deepEqual(log.messages, [offer])
  }
  async function connect() {
    await start()
    assert.equal(call.accept("reply"), undefined)
    await nextTurn()
    peer.change("connected")
    await nextTurn()
  }
  function released() {
    assert.equal(time.pending.size, 0)
    assert.equal(microphone.stops, 1)
    assert.equal(peer.closes, 1)
    assert.equal(peer.events.closes, 1)
    assert.equal(audio.playing, false)
  }
  const media = { microphone, remote: new Track(), stream, audio, peer, events: peer.events }
  return { call, time, ...log, ...media, mediaDevices, voice, start, connect, released }
}

test("injection is idle and only one audio offer uses the final gathered description", async () => {
  const { call, time, messages, requests, configurations, peer, microphone, stream } = fixture()
  assert.deepEqual(requests, [])
  assert.deepEqual(configurations, [])
  assert.deepEqual(messages, [])
  assert.equal(time.pending.size, 0)

  peer.iceGatheringState = "gathering"
  assert.equal(call.start(), undefined)
  call.start()
  assert.equal(call.mute(true), undefined)
  await nextTurn()
  assert.deepEqual(requests, [{ audio: true, video: false }])
  assert.deepEqual(configurations, [{ sdpSemantics: "unified-plan" }])
  assert.deepEqual(peer.negotiation, {
    sender: { track: microphone, source: stream },
    label: "oai-events"
  })
  assert.equal(microphone.enabled, false)
  assert.deepEqual(messages, [])

  peer.localDescription = { type: "offer", sdp: "gathered", extra: "ignored" }
  peer.iceGatheringState = "complete"
  peer.emit("icegatheringstatechange")
  peer.emit("icecandidate", { candidate: null })
  assert.equal(time.pending.size, 0)
  assert.deepEqual(messages, [{ type: "offer", sdp: "gathered" }])
  call.stop()
})

test("gathering stops waiting at one second and never sends a second offer", async () => {
  const { call, time, peer, messages } = fixture()
  peer.iceGatheringState = "gathering"
  call.start()
  await nextTurn()
  time.tick(999)
  peer.emit("icecandidate", { candidate: {} })
  assert.deepEqual(messages, [])
  time.tick(1)
  assert.deepEqual(messages, [offer])
  peer.iceGatheringState = "complete"
  peer.emit("icegatheringstatechange")
  assert.deepEqual(messages, [offer])
  call.stop()
})

test("missing, blank and non-string local descriptions never cross the bridge", async () => {
  for (const sdp of [undefined, "  ", { text: "ignored" }]) {
    const { call, peer, messages, released } = fixture()
    peer.setLocalDescription = async () => {
      peer.localDescription = { sdp }
    }
    call.start()
    await nextTurn()
    assert.deepEqual(messages, [{ type: "ended", reason: "connection" }])
    released()
  }
})

test("an early connection waits for the one accepted answer before going live", async () => {
  const { call, start, peer, messages, time, released } = fixture()
  const answer = Promise.withResolvers()
  await start()
  peer.setRemoteDescription = (description) => {
    peer.answers.push(structuredClone(description))
    return answer.promise
  }
  assert.equal(call.accept("reply"), undefined)
  call.accept("duplicate")
  peer.change("connected")
  assert.deepEqual(messages, [offer])
  assert.deepEqual(peer.answers, [{ type: "answer", sdp: "reply" }])
  answer.resolve()
  await nextTurn()
  peer.change("disconnected")
  peer.change("connected")
  time.tick(10_000)
  await nextTurn()
  assert.deepEqual(
    messages.filter(({ type }) => type !== "level"),
    [offer, live]
  )
  assert.equal(call.stop(), undefined)
  released()
})

test("connection times out ten seconds after setting the answer", async () => {
  const { call, start, time, peer, messages, released } = fixture()
  await start()
  time.tick(10_000)
  call.accept("reply")
  await nextTurn()
  time.tick(9_999)
  assert.deepEqual(messages, [offer])
  time.tick(1)
  peer.change("connected")
  assert.deepEqual(messages, [offer, { type: "ended", reason: "timeout" }])
  released()
})

test("remote audio plays through local mute and explicit stop releases both sides silently", async () => {
  const { call, connect, peer, audio, remote, microphone, released, messages } = fixture()
  await connect()
  const stream = new Stream([remote])
  peer.emit("track", { track: remote, streams: [stream] })
  assert.equal(audio.srcObject, stream)
  assert.equal(audio.playing, true)
  call.mute(true)
  assert.equal(microphone.enabled, false)
  assert.equal(remote.enabled, true)
  assert.equal(audio.playing, true)
  call.mute(false)
  assert.equal(microphone.enabled, true)
  call.stop()
  call.stop()
  call.start()
  await nextTurn()
  released()
  assert.equal(audio.srcObject, null)
  assert.equal(remote.stops, 1)
  assert.deepEqual(messages, [offer, live, silent])
})

test("levels sample the loudest finite audio stats at 100 ms intervals", async () => {
  const { call, peer, time, messages, connect } = fixture()
  const local = { type: "media-source", kind: "audio", audioLevel: 0.6 }
  const remote = { type: "inbound-rtp", kind: "audio", audioLevel: 0.4 }
  peer.stats = [
    local,
    remote,
    { ...local, audioLevel: 0.1 },
    { ...remote, audioLevel: 0.2 },
    { ...local, kind: "video", audioLevel: 1 },
    { ...remote, audioLevel: "1" },
    { ...remote, audioLevel: Infinity },
    { ...local, audioLevel: NaN },
    { ...local, type: "outbound-rtp", audioLevel: 1 }
  ]
  await connect()
  time.tick(99)
  await nextTurn()
  assert.deepEqual(messages, [offer, live, { type: "level", local: 0.6, remote: 0.4 }])
  peer.stats = [
    { ...local, audioLevel: -1 },
    { ...remote, audioLevel: 2 }
  ]
  time.tick(1)
  await nextTurn()
  assert.deepEqual(messages.at(-1), { type: "level", local: 0, remote: 1 })
  call.mute(true)
  peer.stats = [local, remote]
  time.tick(100)
  await nextTurn()
  assert.deepEqual(messages.at(-1), { type: "level", local: 0, remote: 0.4 })
  call.stop()
})

test("only session.closed ends the call and only Swift's reason codes cross the bridge", async () => {
  for (const [input, reason] of [
    ["expired", "expired"],
    ["content", "content"],
    ["remote_hangup", "connection"],
    ["connection_lost", "connection"],
    ["permission", "closed"],
    ["constructor", "closed"],
    [{ detail: "ignored" }, "closed"],
    [undefined, "closed"]
  ]) {
    const { events, start, messages, released } = fixture()
    await start()
    for (const data of ["{", "null", '{"type":"response.done","reason":"expired"}'])
      events.emit("message", { data })
    assert.deepEqual(messages, [offer])
    let data = JSON.stringify({ type: "session.closed", reason: input, text: "ignored" })
    if (input === "content") data = new TextEncoder().encode(data).buffer
    events.emit("message", { data })
    events.emit("error")
    assert.deepEqual(messages, [offer, { type: "ended", reason }])
    released()
  }
})

test("capture failures reveal only permission or microphone", async () => {
  for (const [name, reason] of [
    ["NotAllowedError", "permission"],
    ["SecurityError", "permission"],
    ["NotFoundError", "microphone"],
    ["NotReadableError", "microphone"]
  ]) {
    const { call, mediaDevices, messages, configurations } = fixture()
    mediaDevices.getUserMedia = async () => {
      throw Object.assign(new Error("ignored"), { name })
    }
    call.start()
    await nextTurn()
    assert.deepEqual(messages, [{ type: "ended", reason }])
    assert.deepEqual(configurations, [])
  }
})

test("track loss and transport failures end once and silence streamless audio", async () => {
  for (const [fail, reason] of [
    [({ microphone }) => microphone.emit("ended"), "microphone"],
    [({ remote }) => remote.emit("ended"), "connection"],
    [({ peer }) => peer.change("failed"), "connection"],
    [({ events }) => events.emit("error"), "connection"],
    [({ audio }) => audio.emit("error"), "connection"],
    [({ events }) => events.emit("close"), "closed"],
    [({ peer }) => peer.change("closed"), "closed"]
  ]) {
    const session = fixture()
    const { connect, peer, remote, audio, messages, released } = session
    await connect()
    peer.emit("track", { track: remote, streams: [] })
    assert.equal(audio.srcObject.getTracks()[0], remote)
    assert.equal(audio.playing, true)
    fail(session)
    assert.deepEqual(messages, [offer, live, silent, { type: "ended", reason }])
    assert.equal(audio.srcObject, null)
    assert.equal(remote.stops, 1)
    released()
  }
})

for (const outcome of ["rejection", "stop"]) {
  test(`pending operations run once and release the call on ${outcome}`, async () => {
    for (const [method, result, expected] of [
      ["createOffer", offer, []],
      ["setLocalDescription", undefined, []],
      ["setRemoteDescription", undefined, [offer]],
      ["getStats", new Map(), [offer, live]]
    ]) {
      const { peer, call, time, messages, released } = fixture()
      const operation = Promise.withResolvers()
      let calls = 0
      peer[method] = () => {
        calls++
        return operation.promise
      }
      call.start()
      await nextTurn()
      call.accept("reply")
      await nextTurn()
      peer.change("connected")
      time.tick(500)
      assert.equal(calls, 1, method)
      if (outcome === "stop") {
        call.stop()
        operation.resolve(result)
      } else {
        operation.reject(new Error("ignored"))
        expected.push({ type: "ended", reason: "connection" })
      }
      await nextTurn()
      assert.deepEqual(messages, expected, method)
      released()
    }
  })
}

test("a synchronous bridge failure stops capture and reports only the fixed reason", async () => {
  const { call, voice, messages, released } = fixture()
  voice.postMessage = (message) => {
    if (message.type === "offer") throw new Error("ignored")
    messages.push(structuredClone(message))
  }
  call.start()
  await nextTurn()
  assert.deepEqual(messages, [{ type: "ended", reason: "connection" }])
  released()
})

test("a playback rejection still stops tracks if a cleanup step throws", async () => {
  const { start, peer, audio, remote, released, messages } = fixture()
  await start()
  audio.play = async () => {
    throw new Error("ignored")
  }
  audio.pause = () => {
    throw new Error("ignored")
  }
  peer.emit("track", { track: remote })
  await nextTurn()
  assert.deepEqual(messages, [offer, { type: "ended", reason: "connection" }])
  assert.equal(audio.srcObject, null)
  assert.equal(remote.stops, 1)
  released()
})

test("stop during capture discards late tracks without opening a peer", async () => {
  const { call, mediaDevices, stream, microphone, configurations, messages } = fixture()
  const capture = Promise.withResolvers()
  mediaDevices.getUserMedia = () => capture.promise
  call.start()
  call.stop()
  capture.resolve(stream)
  await nextTurn()
  assert.equal(microphone.stops, 1)
  assert.deepEqual(configurations, [])
  assert.deepEqual(messages, [])
})

test("stop cancels gathering and ignores all late offers", async () => {
  const { call, time, peer, messages, released } = fixture()
  peer.iceGatheringState = "gathering"
  call.start()
  await nextTurn()
  assert.equal(time.pending.size, 1)
  call.stop()
  released()
  peer.emit("icecandidate", { candidate: null })
  time.tick(1_000)
  assert.deepEqual(messages, [])
})

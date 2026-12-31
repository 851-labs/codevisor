export function installVoicePeer(page) {
  const gatheringLimit = 1_000
  const connectionLimit = 10_000
  const levelInterval = 100
  const closedReasons = new Map([
    ["expired", "expired"],
    ["content", "content"],
    ["remote_hangup", "connection"],
    ["connection_lost", "connection"]
  ])
  const cleanups = [cancelTimer]
  let state = "idle"
  let sendToHost
  let peer
  let microphone
  let muted = false
  let timer

  page.bloodCall = { start, accept, mute, stop }

  function start() {
    if (state !== "idle") return
    state = "starting"
    void run(makeOffer)
  }

  function accept(sdp) {
    if (state !== "offered") return
    state = "answering"
    void run(() => setAnswer(sdp))
  }

  function mute(value) {
    if (state === "stopped" || typeof value !== "boolean") return
    muted = value
    try {
      if (microphone) microphone.enabled = !muted
    } catch {
      end("microphone")
    }
  }

  function stop() {
    state = "stopped"
    releaseResources()
    microphone = undefined
    peer = undefined
  }

  function end(reason) {
    if (state === "stopped") return
    stop()
    void post({ type: "ended", reason })
  }

  async function post(message) {
    try {
      await sendToHost(message)
    } catch {
      end("connection")
    }
  }

  async function run(action) {
    if (state === "stopped") return
    try {
      await action()
    } catch {
      end("connection")
    }
  }

  function listen(target, type, action) {
    const listener = (event) => {
      void run(() => action(event))
    }
    target.addEventListener(type, listener)
    cleanups.push(() => target.removeEventListener(type, listener))
  }

  function schedule(action, delay) {
    const id = page.setTimeout(() => {
      if (id !== timer) return
      timer = undefined
      void run(action)
    }, delay)
    timer = id
  }

  function cancelTimer() {
    if (timer === undefined) return
    page.clearTimeout(timer)
    timer = undefined
  }

  function releaseResources() {
    while (cleanups.length) {
      try {
        cleanups.pop()()
      } catch {
        continue
      }
    }
  }

  async function makeOffer() {
    const voice = page.webkit.messageHandlers.voice
    sendToHost = voice.postMessage.bind(voice)

    const stream = await openMicrophone()
    if (state === "stopped") return
    openPeer(stream)

    const offer = await peer.createOffer()
    if (state === "stopped") return
    await peer.setLocalDescription(offer)
    if (state === "stopped") return
    waitForIce()
  }

  async function openMicrophone() {
    try {
      const stream = await page.navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      const tracks = stream.getTracks()
      for (const track of tracks) cleanups.push(() => track.stop())
      if (state === "stopped") return releaseResources()

      microphone = tracks.find((track) => track.kind === "audio")
      if (!microphone || microphone.readyState === "ended") return end("microphone")
      listen(microphone, "ended", () => end("microphone"))
      microphone.enabled = !muted
      return stream
    } catch (error) {
      const denied = error?.name === "NotAllowedError" || error?.name === "SecurityError"
      return end(denied ? "permission" : "microphone")
    }
  }

  function openPeer(stream) {
    peer = new page.RTCPeerConnection({ sdpSemantics: "unified-plan" })
    cleanups.push(() => peer.close())
    listen(peer, "connectionstatechange", connectionChanged)
    listen(peer, "iceconnectionstatechange", connectionChanged)
    listen(peer, "track", playAudio)
    peer.addTrack(microphone, stream)

    const events = peer.createDataChannel("oai-events")
    cleanups.push(() => events.close())
    events.binaryType = "arraybuffer"
    listen(events, "message", receiveEvent)
    listen(events, "error", () => end("connection"))
    listen(events, "close", () => end("closed"))
  }

  function waitForIce() {
    state = "gathering"
    if (peer.iceGatheringState === "complete") return sendOffer()
    listen(peer, "icegatheringstatechange", () => {
      if (peer.iceGatheringState === "complete") sendOffer()
    })
    listen(peer, "icecandidate", ({ candidate }) => {
      if (candidate === null) sendOffer()
    })
    schedule(sendOffer, gatheringLimit)
  }

  function sendOffer() {
    if (state !== "gathering") return
    cancelTimer()
    const sdp = peer.localDescription?.sdp
    if (typeof sdp !== "string" || !sdp.trim()) return end("connection")

    state = "offered"
    void post({ type: "offer", sdp })
  }

  async function setAnswer(sdp) {
    if (typeof sdp !== "string" || !sdp.trim()) return end("connection")
    await peer.setRemoteDescription({ type: "answer", sdp })
    if (state === "stopped") return

    state = "connecting"
    schedule(() => end("timeout"), connectionLimit)
    connectionChanged()
  }

  function connectionChanged() {
    const states = new Set([peer.connectionState, peer.iceConnectionState])
    if (states.has("failed")) return end("connection")
    if (states.has("closed")) return end("closed")
    if (state !== "connecting" || peer.connectionState !== "connected") return

    cancelTimer()
    state = "live"
    void post({ type: "live" })
    void run(readLevels)
  }

  function playAudio({ track, streams }) {
    if (track.kind !== "audio") return track.stop()
    cleanups.push(() => track.stop())
    if (track.readyState === "ended") return end("connection")
    listen(track, "ended", () => end("connection"))

    const audio = page.document.createElement("audio")
    cleanups.push(() => {
      audio.srcObject = null
    })
    cleanups.push(() => audio.pause())
    listen(audio, "error", () => end("connection"))
    audio.autoplay = true
    audio.srcObject = streams?.[0] ?? new page.MediaStream([track])
    return audio.play()
  }

  function receiveEvent({ data }) {
    let event
    try {
      if (typeof data !== "string") data = new page.TextDecoder().decode(data)
      event = JSON.parse(data)
    } catch {
      return
    }
    if (event?.type === "session.closed") end(closedReasons.get(event.reason) ?? "closed")
  }

  async function readLevels() {
    const report = await peer.getStats()
    if (state !== "live") return

    let local = 0
    let remote = 0
    report.forEach(({ kind, type, audioLevel }) => {
      if (kind !== "audio" || !Number.isFinite(audioLevel)) return
      const level = Math.min(1, audioLevel)
      if (type === "media-source" && !muted) local = Math.max(local, level)
      if (type === "inbound-rtp") remote = Math.max(remote, level)
    })

    void post({ type: "level", local, remote })
    if (state === "live") schedule(readLevels, levelInterval)
  }
}

export function voiceHeader() {
  const script = "(" + installVoicePeer.toString() + ")(window)"
  return Buffer.from("static NSString *const VoiceSource = @" + JSON.stringify(script) + ";\n")
}

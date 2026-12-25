export function videoFrame(document, action, seconds) {
  const video = document.querySelector("video")
  if (!video) return "wait"
  if (video.error || video.hidden) return "failed"
  if (!video.currentSrc || video.readyState < 1) return "wait"
  if (video.currentSrc !== video.src || video.srcObject) return "failed"
  if (action === "probe" && video.readyState < 2) return "wait"
  const { duration, videoWidth, videoHeight } = video
  if (!Number.isFinite(duration) || duration <= 0 || !videoWidth || !videoHeight) return "failed"

  const state = (video[Symbol.for("codevisor.preview.frame")] ??= {})
  const VideoFrame = document.defaultView?.VideoFrame
  if (!VideoFrame && action === "probe" && !state.watching && video.requestVideoFrameCallback) {
    state.watching = true
    const sample = (_, info) => {
      state.at = info.mediaTime
      video.requestVideoFrameCallback(sample)
    }
    video.addEventListener("seeking", () => {
      state.at = null
    })
    video.requestVideoFrameCallback(sample)
  }
  if (action !== "read") state.seek = null
  if (action === "pause" && !VideoFrame && !video.ended) {
    const at = state.at
    seconds = Number.isFinite(at) && at >= 0 && at < duration ? at : video.currentTime
    action = "seek"
  }
  if (action === "seek" || action === "restore") {
    if (!Number.isFinite(seconds) || seconds < 0 || seconds >= duration) return "failed"
    video.pause()
    if (action === "seek" || Math.abs(video.currentTime - seconds) > 0.001) {
      state.at = null
      if (video.ended) video.load()
      if (action === "seek") {
        const seek = { target: seconds, complete: false }
        state.seek = seek
        video.addEventListener(
          "seeked",
          () => {
            seek.complete = true
          },
          { once: true }
        )
      }
      video.currentTime = seconds
    }
    return "wait"
  }
  if (action === "pause") {
    const playing = video.paused === false && !video.ended
    video.pause()
    if (playing) return "wait"
  }
  if (video.seeking || video.readyState < 2) return "wait"
  const seek = state.seek
  if (seek && (!seek.complete || Math.abs(seek.target - video.currentTime) > 0.002)) return "wait"
  const probe = action === "probe"
  if (!probe && !video.paused && !video.ended) return "failed"
  const scale = Math.min(2048 / Math.max(videoWidth, videoHeight), 1)
  const canvas = document.createElement("canvas")
  canvas.width = probe ? 1 : Math.max(1, Math.round(videoWidth * scale))
  canvas.height = probe ? 1 : Math.max(1, Math.round(videoHeight * scale))
  let frame
  try {
    const context = canvas.getContext("2d", { alpha: false })
    if (!context) return "failed"
    if (VideoFrame) frame = new VideoFrame(video)
    const sample = frame?.timestamp / 1_000_000
    if (seek && frame && Number.isFinite(sample)) {
      const span = frame.duration / 1_000_000
      if (sample > seek.target + 0.002) return "wait"
      if (span > 0 && sample + span < seek.target - 0.002) return "wait"
    }
    context.drawImage(frame ?? video, 0, 0, canvas.width, canvas.height)
    const png = canvas.toDataURL("image/png")
    if (!png.startsWith("data:image/png;base64,") || png.length > 24 * 1024 * 1024) return "failed"
    if (probe) return "ready"
    const at =
      Number.isFinite(sample) && sample >= 0 && sample < duration ? sample : video.currentTime
    return { at, clock: video.currentTime, duration, png }
  } catch {
    return "failed"
  } finally {
    frame?.close()
  }
}

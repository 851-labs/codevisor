/* oxlint-disable unicorn/consistent-function-scoping */
Object.freeze((discover, toggle) => {
  const mode = "picture-in-picture"
  const playing = (element) => !element.paused && !element.ended
  const standard = (video) =>
    document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function"
  const supported = (video) => {
    if (video.disablePictureInPicture || !video.videoWidth || !video.readyState) return false
    if (standard(video)) return true
    try {
      return (
        !!video.webkitSupportsPresentationMode?.(mode) &&
        typeof video.webkitSetPresentationMode === "function"
      )
    } catch {
      return false
    }
  }
  const media = Array.from(document.querySelectorAll("audio,video"))
  const videos = media.filter((element) => element.tagName === "VIDEO")
  const active =
    document.pictureInPictureElement ||
    videos.find((video) => video.webkitPresentationMode === mode)
  const size = (video) => video.videoWidth * video.videoHeight
  const candidate = videos
    .filter(supported)
    .toSorted((a, b) => Number(playing(b)) - Number(playing(a)) || size(b) - size(a))[0]
  if (toggle) {
    try {
      if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {})
      else if (active) active.webkitSetPresentationMode("inline")
      else if (candidate && standard(candidate)) candidate.requestPictureInPicture().catch(() => {})
      else if (candidate) candidate.webkitSetPresentationMode(mode)
    } catch {}
  }
  const state = {
    page: location.href,
    media: { playing: media.some(playing), video: !!candidate, pip: !!active }
  }
  if (discover) {
    state.icons = Array.from(document.querySelectorAll("link[rel]"))
      .filter(
        (link) =>
          (link.relList.contains("icon") || link.relList.contains("apple-touch-icon")) &&
          (!link.media || matchMedia(link.media).matches) &&
          link.href &&
          link.href.length <= 8192
      )
      .toSorted((a, b) => Number(a.type === "image/svg+xml") - Number(b.type === "image/svg+xml"))
      .slice(0, 16)
      .map((link) => link.href)
  }
  return state
})

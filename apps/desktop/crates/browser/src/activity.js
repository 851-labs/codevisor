Object.freeze((discard) => {
  if (discard) {
    try {
      if (
        document.readyState !== "complete" ||
        window.opener ||
        window.frames.length ||
        window.history.length !== 1 ||
        window.history.state != null ||
        window.scrollX ||
        window.scrollY ||
        window.sessionStorage.length ||
        document.querySelector(
          "iframe,object,embed,canvas,dialog[open],input[type=file],input[type=password]"
        ) ||
        document.designMode === "on" ||
        document.fullscreenElement ||
        document.pointerLockElement
      )
        return [false]
      const elements = document.getElementsByTagName("*")
      for (let i = 0; i < elements.length; i++) if (elements[i].shadowRoot) return [false]
    } catch {
      return [false]
    }
  }
  if (document.pictureInPictureElement) return [false]
  for (const media of document.querySelectorAll("audio,video")) {
    if (
      (!media.paused && !media.ended) ||
      media.webkitPresentationMode === "picture-in-picture" ||
      (discard && (media.srcObject || (media.currentTime > 0 && !media.ended)))
    )
      return [false]
  }
  for (const field of document.querySelectorAll("input,textarea,select,[contenteditable]")) {
    if (field.isContentEditable) {
      if (discard || field.textContent.trim()) return [false]
    } else if (field.tagName === "SELECT") {
      if (Array.from(field.options).some((option) => option.selected !== option.defaultSelected))
        return [false]
    } else if (field.type === "checkbox" || field.type === "radio") {
      if (field.checked !== field.defaultChecked) return [false]
    } else if (field.value !== field.defaultValue) return [false]
  }
  return discard ? [true, location.href] : [true]
})

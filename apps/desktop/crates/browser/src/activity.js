;(() => {
  if (document.pictureInPictureElement) return [false]
  for (const media of document.querySelectorAll("audio,video")) {
    if ((!media.paused && !media.ended) || media.webkitPresentationMode === "picture-in-picture")
      return [false]
  }
  for (const field of document.querySelectorAll('input,textarea,select,[contenteditable="true"]')) {
    if (field.isContentEditable) {
      if (field.textContent.trim()) return [false]
    } else if (field.tagName === "SELECT") {
      if (Array.from(field.options).some((option) => option.selected !== option.defaultSelected))
        return [false]
    } else if (field.type === "checkbox" || field.type === "radio") {
      if (field.checked !== field.defaultChecked) return [false]
    } else if (field.value !== field.defaultValue) return [false]
  }
  return [true]
})()

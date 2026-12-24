const media = document.querySelector("video, audio")
const failure = document.querySelector("[role=status]")

function showError() {
  media.hidden = true
  failure.hidden = false
}

media.addEventListener("error", showError, { once: true })
if (media.error) showError()

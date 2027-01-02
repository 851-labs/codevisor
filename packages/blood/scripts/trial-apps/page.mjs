import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { pathToFileURL } from "node:url"

const board = readFileSync(new URL("board.html", import.meta.url), "utf8")
const SAMPLES_PORT = 4000

const around = (rows) => {
  const frame = document.querySelector("iframe")
  const native = window.webkit?.messageHandlers?.codevisorApp
  const tell = native?.postMessage.bind(native)
  const answer = (id, result) => frame.contentWindow.postMessage({ jsonrpc: "2.0", id, result }, "*")
  window.addEventListener("message", ({ data }) => {
    if (data.id !== undefined) answer(data.id, { content: [], structuredContent: { rows } })
  })
  frame.addEventListener("load", () => {
    const { body } = frame.contentDocument
    const measure = () => tell?.({ type: "size", height: Math.ceil(body.getBoundingClientRect().height) })
    new ResizeObserver(measure).observe(body)
  })
  window.codevisorHost = { displayModeChanged() {}, setTheme() {}, teardown: async () => {} }
}

export const boardPage = (theme) => `<!doctype html>
<html lang="en" style="color-scheme: ${theme === "dark" ? "dark" : "light"}">
<meta charset="utf-8">
<title>Trial board</title>
<style>html, body { margin: 0; background: transparent; overflow: hidden } iframe { display: block; border: 0; width: 100%; height: 100vh }</style>
<iframe title="Trial board" srcdoc="${board.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></iframe>
<script>(${around.toString()})(${JSON.stringify(Array.from({ length: 12 }, (_, i) => `Row ${i + 1}`))})</script>
</html>`

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  createServer((request, response) => {
    const { searchParams } = new URL(request.url, "http://127.0.0.1")
    response.setHeader("content-type", "text/html; charset=utf-8")
    response.end(boardPage(searchParams.get("theme")))
  }).listen(SAMPLES_PORT, "127.0.0.1")
}

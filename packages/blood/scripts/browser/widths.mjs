import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, writeFile } from "node:fs/promises"
import { createServer } from "node:http"

const folder = "build/browser-widths"
await mkdir(folder, { recursive: true })
const script = `${folder}/steps`
await writeFile(script, `0.2 size 1216 680
1 press localhost:3000, nested tab
1.5 move 620 110
2 settle
45 key cmd+d
45.2 settle
49 press File
49.2 settle
52 key enter
52.2 settle
55 key enter
55.2 settle
60 drag 613 372 639 372 2
62.2 settle
68 key cmd+w
68.2 settle
75 key opt+cmd+b
75.2 settle
82 size 1100 680
82.2 settle
89 quit
`)

const page = `<!doctype html>
<title>Viewport</title>
<style>html { overflow: hidden } body { margin: 0; font: 24px system-ui }</style>
<output></output>
<script>
  const root = document.documentElement
  let timer
  function measure() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      const rect = root.getBoundingClientRect()
      document.querySelector("output").value = innerWidth + " / " + rect.width
      fetch("/width/" + innerWidth + "/" + rect.width, { cache: "no-store" })
    }, 1200)
  }
  window.addEventListener("resize", measure)
  measure()
</script>`

const readings = []
const site = createServer((request, response) => {
  if (request.url === "/") return response.writeHead(200, { "Content-Type": "text/html" }).end(page)
  const match = /^\/width\/(\d+)\/([\d.]+)$/.exec(request.url)
  if (match) {
    const reading = [Number(match[1]), Number(match[2])]
    if (reading.some((width, i) => width !== readings.at(-1)?.[i])) readings.push(reading)
  }
  return response.writeHead(204).end()
})
site.listen(3000, "127.0.0.1")
await once(site, "listening")
try {
  const app = spawn("./b", ["client", "--samples", "--script", script, "--out", folder], { stdio: "inherit" })
  const [code] = await once(app, "exit")
  assert.equal(code, 0)
} finally {
  site.close()
}

const workspace = 1216 - 270 - 260
const expected = {
  initial: workspace - 2,
  split: (workspace - 1) / 2 - 2,
  dragged: workspace - 1 - 320 - 2,
  closed: workspace - 2,
  inspectorHidden: 1216 - 270 - 2,
  resized: 1100 - 270 - 2
}
console.log("Settled viewport and document widths", readings)
let index = 0
let previous = expected.initial
for (const [stage, pane] of Object.entries(expected)) {
  for (;;) {
    assert.ok(index < readings.length, `${stage} never reached ${pane}, last width was ${previous}`)
    const [viewport, rect] = readings[index++]
    assert.equal(rect, viewport, stage)
    const distance = Math.abs(viewport - pane)
    if (distance > 0.5) {
      assert.ok(distance < Math.abs(previous - pane), `${stage} expected ${pane}, got ${viewport}`)
    }
    previous = viewport
    if (distance <= 0.5) break
  }
}
assert.equal(index, readings.length, "viewport changed after the final resize")

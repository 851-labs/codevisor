import { execFile } from "node:child_process"
import { createServer } from "node:http"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { promisify } from "node:util"

const tools = join(import.meta.dirname, "../chat-tools.mjs")
const PAGE = `<!doctype html><meta name=viewport content="width=device-width"><title>Trial</title><body style="font:16px sans-serif">
<label>Name <input id=name></label> <button onclick="said.textContent='Hello '+document.getElementById('name').value">Greet</button>
<p id=said></p><a href=/second target=_blank>Second page</a> <a href=/list.csv download>Download list</a>
<button onclick="said.textContent=confirm('Sure?')">Ask</button><p id=size></p>
<script>setInterval(()=>size.textContent=innerWidth+' x '+innerHeight,200)</script>`
const ANSWERS = {
  "/list.csv": ["text/csv", "a,b\n1,2\n"],
  "/second": ["text/html", "<title>Second</title>Second page"]
}
const site = createServer(({ url }, response) => {
  const [type, body] = ANSWERS[url] ?? ["text/html", PAGE]
  response.writeHead(200, { "content-type": type })
  response.end(body)
}).listen(0, "127.0.0.1")
await new Promise((done) => site.once("listening", done))
const address = `http://127.0.0.1:${site.address().port}/`

const press = (name) => `await tab.playwright.getByRole("button", { name: "${name}" }).click();`
const said = `await tab.playwright.locator("#said").textContent()`
const greet = (name) => `await tab.playwright.getByLabel("Name").fill("${name}"); ${press("Greet")} ${said}`
const STEPS = [
  ["A page opens behind the tab in front. If the chat has no full access, a question stands in it: allow it. Then go to the new tab.",
    `var tab = await browser.tabs.new(); await tab.goto("${address}"); await tab.title()`, (it) => it === "Trial"],
  ["Beside the address stands “Chat controls this page · Take over”. A pointer glides to Greet, and the page says Hello Ada.", greet("Ada"), (it) => it === "Hello Ada"],
  ["The page shows smaller in the pane and says 1600 x 1200. The bar with the dimensions is there.",
    `var view = await tab.capabilities.get("viewport"); await view.set({ width: 1600, height: 1200 }); await tab.playwright.waitForTimeout(600); await tab.playwright.locator("#size").textContent()`,
    (it) => it === "1600 x 1200"],
  ["The pointer still lands on Greet, although all is smaller: Hello Bea.", greet("Bea"), (it) => it === "Hello Bea"],
  ["A phone, 390 x 844.", `await view.set({ width: 390, height: 844, mobile: true }); await tab.playwright.waitForTimeout(600); await tab.playwright.locator("#size").textContent()`, (it) => it === "390 x 844"],
  ["The page is as large as its pane again, and the bar is gone.", `await view.reset(); await tab.playwright.waitForTimeout(600); await tab.playwright.locator("#size").textContent()`, (it) => /^\d+ x \d+$/.test(it) && it !== "390 x 844"],
  ["A question of the page comes and goes, and the page says true.", `${press("Ask")} await (await tab.getJsDialog()).accept(); await tab.playwright.waitForTimeout(300); ${said}`, (it) => it === "true"],
  ["A tab with Second page opens behind the one in front.",
    `var opened = tab.playwright.waitForEvent("popup", { timeoutMs: 8000 }); await tab.playwright.getByRole("link", { name: "Second page" }).click(); await (await opened).title()`, (it) => it === "Second"],
  ["The file lies in the Downloads folder, and the button for downloads stands beside the address. The answer is the server's own copy.",
    `var file = tab.playwright.waitForEvent("download", { timeoutMs: 8000 }); await tab.playwright.getByRole("link", { name: "Download list" }).click(); await (await file).path({ timeoutMs: 8000 })`,
    (it) => typeof it === "string" && /list.*\.csv$/.test(it)]
]

const run = async (code) => {
  const words = [tools, ...process.argv.slice(2), code]
  const ended = await promisify(execFile)(process.execPath, words, { maxBuffer: 1 << 24 }).catch(
    (failure) => {
      throw new Error(failure.stdout || failure.stderr)
    }
  )
  return JSON.parse(ended.stdout.split("\n")[0]).result
}
const forgetTabsOfBefore = () =>
  run(`await use("use_backend", { backend: "builtin" }); return use("tabs", { action: "list" })`).catch(() => undefined)
await forgetTabsOfBefore()
let failed = 0
for (const [look, code, isRight] of STEPS) {
  const got = await run(`return js(${JSON.stringify(code)})`).catch(({ message }) => message.trim().slice(0, 300))
  if (!isRight(got)) failed += 1
  console.log(isRight(got) ? "ok  " : "BAD ", look, "\n     It said:", got, "\n")
  await sleep(2500)
}
console.log("Last, by hand: press “Take over”. The words over the page go, and the page stays.")
console.log(failed === 0 ? "All answers were right." : `${failed} answers were wrong.`)
site.close()
process.exit(failed === 0 ? 0 : 1)

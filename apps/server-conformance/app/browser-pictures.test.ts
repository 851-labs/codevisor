import { describe, expect, it } from "vitest"

import { BUILTIN, openShop } from "./browser-machine.js"
import { chromeProgram, servePages } from "./throwaway-chrome.js"
import type { Answer } from "./tool-machine.js"

const PAINTED = `async (data) => {
  const image = new Image()
  image.src = "data:image/png;base64," + data
  await image.decode()
  const canvas = new OffscreenCanvas(image.width, image.height)
  const context = canvas.getContext("2d")
  context.drawImage(image, 0, 0)
  const pixels = context.getImageData(0, 0, image.width, image.height).data
  return pixels.filter((shade) => shade < 250).length
}`
const EVALUATE = `const cdp = await tab.capabilities.get("cdp"); const evaluate = async (expression) => (await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;`
const POINTER = `getComputedStyle(document.getElementById("codevisor-pointer-layer")).visibility`
const DRAGGING = `<style>#card,#bin{width:200px;height:100px}</style><div id="card" draggable="true">Card</div><div id="bin" ondragover="event.preventDefault()" ondrop="document.title = 'dropped'">Bin</div>`
const INNER = `<style>body{margin:0}button{position:absolute;left:30px;top:20px;width:120px;height:40px}</style><button>Inside</button>`

const pictureIn = (answer: Answer): Buffer =>
  Buffer.from(answer.content.find(({ type }) => type === "image")?.data ?? "", "base64")

const sizeOf = (png: Buffer): ReadonlyArray<number> => [png.readUInt32BE(16), png.readUInt32BE(20)]

const inTab = (code: string) => `return js(${JSON.stringify(code)})`

const opening = (address: string) =>
  `var tab = await browser.tabs.new(); await tab.playwright.expectNavigation(() => tab.goto(${JSON.stringify(address)}), { waitUntil: "load" });`

describe.skipIf(chromeProgram === undefined)("pictures of a page", () => {
  it("leave the agent's pointer out and put it back afterwards", async () => {
    const { tools, site } = await openShop({
      "/": `<title>Blank</title><body style="margin:0;background:#fff;height:100vh"></body>`
    })
    const shot = await tools.execute(
      `${BUILTIN} ${inTab(`${opening(`${site}/`)} await tab.cua.click({ x: 300, y: 200 }); await tab.playwright.waitForTimeout(900); ${EVALUATE} browser.write(await evaluate(${JSON.stringify(POINTER)})); await tab.screenshot()`)}`
    )
    const data = pictureIn(shot).toString("base64")
    const after = await tools.result(
      inTab(
        `[await evaluate(${JSON.stringify(POINTER)}), await evaluate(${JSON.stringify(`(${PAINTED})("${data}")`)})]`
      )
    )
    expect(after).toEqual(["visible", 0])
  })

  it("show one element at its own size, after a drag", async () => {
    const { tools, site } = await openShop({ "/": DRAGGING })
    const shot = await tools.execute(
      `${BUILTIN} ${inTab(`${opening(`${site}/`)} await tab.playwright.locator("#card").dragTo(tab.playwright.locator("#bin")); await tab.playwright.locator("#bin").screenshot()`)}`
    )
    expect(sizeOf(pictureIn(shot))).toEqual([200, 100])
    expect(await tools.result(inTab("await tab.title()"))).toBe("dropped")
  })

  it("show an element inside another site's frame", async () => {
    const other = (await servePages({ "/": INNER })).replace("127.0.0.1", "localhost")
    const { tools, site } = await openShop({
      "/": `<style>body{margin:0}iframe{position:absolute;left:50px;top:60px;border:0}</style><iframe id="other" src="${other}/"></iframe>`
    })
    const button = `tab.playwright.frameLocator("#other").getByRole("button", { name: "Inside" })`
    const shot = await tools.execute(
      `${BUILTIN} ${inTab(`${opening(`${site}/`)} await ${button}.screenshot()`)}`
    )
    expect(sizeOf(pictureIn(shot))).toEqual([120, 40])
    expect(await tools.result(inTab(`await ${button}.boundingBox()`))).toEqual({
      x: 80,
      y: 80,
      width: 120,
      height: 40
    })
  })
})

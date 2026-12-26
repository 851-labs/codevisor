import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { runInNewContext } from "node:vm"

const source = readFileSync(new URL("../src/find.js", import.meta.url), "utf8")

function element(tag, ...children) {
  const node = {
    localName: tag,
    nodeType: 1,
    style: {
      display: ["body", "p", "div", "pre"].includes(tag) ? "block" : "inline",
      visibility: "visible",
      whiteSpace: tag === "pre" ? "pre" : "normal"
    },
    matches: (query) => query.split(",").includes(tag)
  }
  let last
  for (const value of children) {
    const child = typeof value === "string" ? { nodeType: 3, data: value } : value
    if (last) last.nextSibling = child
    else node.firstChild = child
    child.parentElement = node
    last = child
  }
  return node
}

function findPage(...children) {
  const body = element("body", ...children)
  const order = new Map()
  function index(node) {
    order.set(node, order.size)
    for (let child = node.firstChild; child; child = child.nextSibling) index(child)
  }
  index(body)
  const highlights = new Map()
  class Highlight extends Set {
    constructor(...ranges) {
      super(ranges)
    }
  }
  let change
  const find = runInNewContext("(" + source + ")", {
    window: { CSS: { highlights }, Highlight },
    Highlight,
    Range: { START_TO_START: 0 },
    document: {
      body,
      documentElement: { appendChild() {} },
      createElement: () => ({ remove() {} }),
      createRange: () => ({
        setStart(node, offset) {
          this.startContainer = node
          this.startOffset = offset
        },
        setEnd(node, offset) {
          this.endContainer = node
          this.endOffset = offset
        },
        compareBoundaryPoints(how, other) {
          if (how !== 0) throw new Error("Only comparing range starts is supported")
          if (this.startContainer === other.startContainer)
            return Math.sign(this.startOffset - other.startOffset)
          return Math.sign(order.get(this.startContainer) - order.get(other.startContainer))
        },
        getBoundingClientRect() {
          return this.startContainer.rect ?? { top: 80, bottom: 99, left: 10, right: 75 }
        }
      })
    },
    MutationObserver: class {
      constructor(callback) {
        this.notify = callback
      }
      observe(_target, options) {
        change = (attribute) => {
          if (
            !attribute ||
            options.attributeFilter?.includes(attribute) ||
            (options.attributes && !options.attributeFilter)
          )
            this.notify()
        }
      }
      disconnect() {
        change = () => {}
      }
    },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    innerHeight: 500,
    innerWidth: 400,
    getComputedStyle: (node) => node.style
  })
  return {
    highlights,
    search: (query, step = 0) => [...find(query, step)],
    change: (attribute) => change(attribute),
    current: () => [...highlights.get("cv-current")][0]
  }
}

export function testFinder() {
  test("the injected page finder is callable and clears an empty search", () => {
    const result = runInNewContext(`(${source})("", 0)`, { window: {} })
    assert.deepEqual([...result], [0, 0])
  })

  test("incremental find clears painted ranges before replacing highlight registry entries", () => {
    const { highlights, search } = findPage("next note and notes")
    assert.deepEqual(search("n"), [1, 4])
    const all = highlights.get("cv-find")
    const first = highlights.get("cv-current")
    assert.deepEqual(search("n", 1), [2, 4])
    assert.equal(first.size, 0)
    const second = highlights.get("cv-current")
    assert.deepEqual(search("notes"), [1, 1])
    assert.equal(second.size, 0)
    assert.equal(all.size, 0)
    assert.equal(highlights.get("cv-find").size, 1)
    search("")
    assert.equal(highlights.size, 0)
  })

  test("find follows rendered phrases across styles and maps UTF-16 offsets back to the page", () => {
    const start = element("b", "🍇 sweet")
    const end = element("em", " pea seeds")
    const { search, current } = findPage(
      element("p", start, "\n    ", end),
      element("p", "Pick a sweet   pea today."),
      element("p", "SWEET ", element("i", "PEA"))
    )
    assert.deepEqual(search("sweet pea"), [1, 3])
    assert.equal(current().startContainer, start.firstChild)
    assert.equal(current().startOffset, 3)
    assert.equal(current().endContainer, end.firstChild)
    assert.equal(current().endOffset, 4)
    assert.deepEqual(search("sweet pea", 1), [2, 3])
    assert.equal(current().endOffset, 18)
    assert.deepEqual(search("seeds"), [1, 1])
    assert.equal(current().startOffset, 5)
  })

  test("only visible inline runs match, with literal punctuation and preformatted spaces", () => {
    const hidden = element("p", "rainwater")
    hidden.style.display = "none"
    const { search } = findPage(
      element("p", element("b", "rain"), "water [a.b]"),
      element("p", "rain", element("br"), "water [axb]"),
      element("p", "rain"),
      element("p", "water"),
      element("script", "rainwater"),
      element("pre", "rain    water"),
      hidden
    )
    assert.deepEqual(search("rainwater"), [1, 1])
    assert.deepEqual(search("[a.b]"), [1, 1])
    assert.deepEqual(search("rain water"), [0, 0])
    assert.deepEqual(search("rain    water"), [1, 1])
  })

  test("live updates preserve the current occurrence through insertions and wrap in either direction", () => {
    const first = element("p", "clock")
    const second = element("p", "orchard")
    const last = element("p", "orchard")
    const { search, current, change } = findPage(first, second, last)
    assert.deepEqual(search("orchard"), [1, 2])
    change()
    assert.deepEqual(search("orchard", 1), [2, 2])
    first.firstChild.data = "orchard"
    change()
    assert.deepEqual(search("orchard", -1), [2, 3])
    assert.equal(current().startContainer, second.firstChild)
    change()
    assert.deepEqual(search("orchard", 1), [3, 3])
    assert.deepEqual(search("orchard", 1), [1, 3])
    assert.deepEqual(search("orchard", -1), [3, 3])
  })

  test("find can recheck a miss and skips hidden content in a collapsed disclosure", () => {
    const body = element("p", "seeds")
    const visible = element("p", "planting")
    const details = element("details", element("summary", "Options"), body)
    const { search, change } = findPage(details, visible)
    assert.deepEqual(search("seeds"), [0, 0])
    visible.firstChild.data = "plant the seeds"
    change()
    assert.deepEqual(search("seeds", 1), [1, 1])
    details.open = true
    change("open")
    assert.deepEqual(search("seeds", -1), [1, 2])
  })

  test("find follows visibility controlled by disclosure and custom attributes", () => {
    const section = element("p", "Juniper valley")
    section.style.display = "none"
    const { search, current, change } = findPage(element("p", "Juniper hill"), section)
    assert.deepEqual(search("Juniper"), [1, 1])
    for (const attribute of ["aria-expanded", "data-state", "data-view"]) {
      section.style.display = "block"
      change(attribute)
      assert.deepEqual(search("Juniper", 1), [2, 2])
      assert.equal(current().startContainer, section.firstChild)
      section.style.display = "none"
      change(attribute)
      assert.deepEqual(search("Juniper", -1), [1, 1])
    }
  })

  test("find continues on the chosen side of a match hidden by a live update", () => {
    const first = element("p", "Juniper hill")
    const section = element("p", "Juniper valley, Juniper garden")
    const last = element("p", "Juniper ridge")
    const { search, current, change } = findPage(first, section, last)
    assert.deepEqual(search("Juniper"), [1, 4])
    assert.deepEqual(search("Juniper", 1), [2, 4])
    section.style.display = "none"
    change("class")
    assert.deepEqual(search("Juniper", 1), [2, 2])
    assert.equal(current().startContainer, last.firstChild)
    section.style.display = "block"
    change("class")
    assert.deepEqual(search("Juniper", -1), [3, 4])
    section.style.display = "none"
    change("class")
    assert.deepEqual(search("Juniper", -1), [1, 2])
    assert.equal(current().startContainer, first.firstChild)
  })

  test("find reveals the actual match near the end of a long scrolling paragraph", () => {
    const line = element("p", "deep")
    const parent = element("div", line)
    const offsets = []
    let y = 325
    const height = 100
    parent.clientHeight = height
    parent.scrollHeight = 400
    parent.style.overflowY = "auto"
    parent.getBoundingClientRect = () => ({ top: 100, bottom: 200, left: 0, right: 400 })
    parent.scrollBy = ({ top }) => {
      offsets.push(top)
      y -= top
      line.firstChild.rect.top = y
      line.firstChild.rect.bottom = y + 17
    }
    line.firstChild.rect = { top: y, bottom: y + 17, left: 20, right: 60 }
    const { search } = findPage(parent)
    assert.deepEqual(search("deep"), [1, 1])
    assert.ok(y >= 100 && y + 17 <= 200)
    search("deep", 1)
    assert.equal(offsets.length, 1)
  })

  test("a frequent match can wrap to the very last occurrence without painting every hit", () => {
    const { search, current, highlights } = findPage("a".repeat(50000))
    assert.deepEqual(search("a"), [1, 50000])
    assert.ok(highlights.get("cv-find").size < 2000)
    assert.deepEqual(search("a", -1), [50000, 50000])
    assert.equal(current().startOffset, 49999)
    assert.equal(current().endOffset, 50000)
  })
}

import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

const source = readFileSync(new URL("../src/find.js", import.meta.url), "utf8")

export function element(tag, ...children) {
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

export function findPage(...children) {
  const body = element("body", ...children)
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
        getBoundingClientRect() {
          return this.startContainer.rect ?? { top: 80, bottom: 99, left: 10, right: 75 }
        }
      })
    },
    MutationObserver: class {
      constructor(callback) {
        change = callback
      }
      observe() {}
      disconnect() {}
    },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    innerHeight: 500,
    innerWidth: 400,
    getComputedStyle: (node) => node.style
  })
  return {
    highlights,
    search: (query, step = 0) => [...find(query, step)],
    change: () => change(),
    current: () => [...highlights.get("cv-current")][0]
  }
}

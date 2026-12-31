const TAG = /<(\/?)([\w-]+)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g
const ATTRIBUTE = /([\w:-]+)="([^"]*)"/g

export const treeOf = (text) => {
  const root = { tag: "root", attributes: {}, children: [] }
  const open = [root]
  for (const [, closes, tag, attributes, isWhole] of text.matchAll(TAG)) {
    if (closes) {
      open.pop()
      continue
    }
    const node = { tag, attributes: attributesOf(attributes), children: [] }
    open.at(-1).children.push(node)
    if (!isWhole) open.push(node)
  }
  return root.children[0]
}

export const textOf = ({ tag, attributes, children }) => {
  const opening = `<${tag}${attributesText(attributes)}`
  if (children.length === 0) return `${opening}/>`
  return `${opening}>${children.map(textOf).join("")}</${tag}>`
}

export const openingOf = (attributes) => `<g${attributesText(attributes)}>`

export const without = (attributes, names) =>
  Object.fromEntries(Object.entries(attributes).filter(([name]) => !names.includes(name)))

export const definitionsIn = (node, found = new Map()) => {
  if (node.attributes.id !== undefined) found.set(node.attributes.id, node)
  for (const child of node.children) definitionsIn(child, found)
  return found
}

const attributesOf = (text) =>
  Object.fromEntries([...text.matchAll(ATTRIBUTE)].map(([, name, value]) => [name, value]))

const attributesText = (attributes) =>
  Object.entries(attributes)
    .map(([name, value]) => ` ${name}="${value}"`)
    .join("")

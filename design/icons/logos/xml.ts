export interface Element {
  readonly tag: string
  readonly attributes: Readonly<Record<string, string>>
  readonly children: Element[]
  text: string
}

const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[!?][^>]*>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

export const readXml = (source: string): Element => {
  const top: Element = { tag: "", attributes: {}, children: [], text: "" }
  const open = [top]
  for (const [, data, closes, tag, attributes, isEmpty, text] of source.matchAll(TOKEN)) {
    const parent = open.at(-1)!
    parent.text += data ?? text ?? ""
    if (!tag) continue
    if (closes) {
      open.pop()
      continue
    }
    const element = { tag, attributes: readAttributes(attributes ?? ""), children: [], text: "" }
    parent.children.push(element)
    if (!isEmpty) open.push(element)
  }
  return top.children.find((element) => element.tag === "svg")!
}

const readAttributes = (source: string): Record<string, string> =>
  Object.fromEntries(
    Array.from(source.matchAll(ATTRIBUTE), ([, name, double, single]) => [name!, double ?? single!])
  )

export const everyElement = (element: Element): Element[] => [
  element,
  ...element.children.flatMap(everyElement)
]

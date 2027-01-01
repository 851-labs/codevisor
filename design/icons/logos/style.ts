import type { Element } from "./xml.ts"

export type Style = Readonly<Record<string, string>>

const INHERITED =
  "fill fill-opacity fill-rule stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin stroke-miterlimit color clip-rule visibility".split(
    " "
  )
export const PLAIN: Style = {
  fill: "#000",
  "fill-opacity": "1",
  "fill-rule": "nonzero",
  stroke: "none",
  "stroke-opacity": "1",
  "stroke-width": "1",
  "stroke-linecap": "butt",
  "stroke-linejoin": "miter",
  "stroke-miterlimit": "4",
  color: "#000"
}

export const styleOf = (element: Element, parent: Style, sheet: Sheet): Style => {
  const inherited = Object.fromEntries(
    INHERITED.flatMap((name) => (parent[name] === undefined ? [] : [[name, parent[name]]]))
  )
  const own = {
    ...element.attributes,
    ...sheet(element),
    ...readDeclarations(element.attributes["style"] ?? "")
  }
  const said = Object.entries(own).filter(([, value]) => value !== "inherit")
  return { ...inherited, ...Object.fromEntries(said) }
}

export const readDeclarations = (source: string): Record<string, string> =>
  Object.fromEntries(
    source
      .split(";")
      .map((one) => one.split(":"))
      .filter((pair) => pair.length > 1)
      .map(([name, ...value]) => [name!.trim(), value.join(":").trim()])
  )

export type Sheet = (element: Element) => Record<string, string>

export const readSheet = (source: string): Sheet => {
  const rules = Array.from(source.matchAll(/([^{}]+)\{([^}]*)\}/g)).flatMap(([, names, body]) =>
    names!.split(",").map((name) => ({ name: name.trim(), said: readDeclarations(body!) }))
  )
  return ({ tag, attributes }) => {
    const names = [tag, `#${attributes["id"]}`]
    for (const one of (attributes["class"] ?? "").split(/\s+/)) names.push(`.${one}`)
    return Object.assign(
      {},
      ...rules.filter((rule) => names.includes(rule.name)).map((r) => r.said)
    )
  }
}

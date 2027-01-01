import { existsSync } from "node:fs"
import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"

import type { Point } from "../source/polygon.ts"
import { fewer } from "./gradient.ts"
import type { Gradient } from "./gradient.ts"
import { inP3, MESH_SIDE } from "./mesh.ts"
import { SQUARE, readPicture } from "./picture.ts"
import type { PaintedLayer } from "./picture.ts"
import { meshName, tableOf } from "./table.ts"
import type { Entry } from "./table.ts"

export interface FileSign {
  readonly name: string
  readonly layers: ReadonlyArray<PaintedLayer>
  readonly isOneColor: boolean
}
export interface Associations {
  readonly fileNames: Readonly<Record<string, string>>
  readonly fileExtensions: Readonly<Record<string, string>>
}

const RESOURCES = join(
  import.meta.dirname,
  "../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Resources"
)
const CATALOG = join(RESOURCES, "FileIcons.xcassets")
const REDRAWN = join(import.meta.dirname, "redrawn")
const OWN = join(import.meta.dirname, "own")
const UNIT = 10

export const readAssociations = async (): Promise<Associations> => {
  const file = await readFile(join(RESOURCES, "FileIcons/associations.json"), "utf8")
  const said: Associations = JSON.parse(file)
  return said
}

export const readFileSigns = async (): Promise<FileSign[]> => {
  const folders = (await readdir(CATALOG)).filter((name) => name.endsWith(".imageset"))
  const signs = await Promise.all(folders.toSorted().map(readFolder))
  return [...(await readOwn()), ...signs.flat()]
}

const readOwn = async (): Promise<FileSign[]> =>
  Promise.all(
    (await readdir(OWN)).toSorted().map(async (file) => ({
      name: `file.${file.replace(".svg", "")}`,
      layers: readPicture(await readFile(join(OWN, file), "utf8")),
      isOneColor: false
    }))
  )

const readFolder = async (folder: string): Promise<FileSign[]> => {
  const files = (await readdir(join(CATALOG, folder))).filter((name) => name.endsWith(".svg"))
  const contents = await readFile(join(CATALOG, folder, "Contents.json"), "utf8")
  const isOneColor = contents.includes('"template"')
  return Promise.all(
    files.toSorted().map(async (file) => {
      const [, light, sign] = file.match(/^file_type_(light_)?(.*)\.svg$/)!
      const redrawn = join(REDRAWN, `${sign}.svg`)
      const source = await readFile(
        existsSync(redrawn) ? redrawn : join(CATALOG, folder, file),
        "utf8"
      )
      const ending = light && files.length > 1 ? ".light" : ""
      return { name: `file.${sign}${ending}`, layers: readPicture(source), isOneColor }
    })
  )
}

export const fileTable = (signs: ReadonlyArray<FileSign>): string =>
  tableOf("file_icons", "The signs of the types of files", signs.map(entryOf), UNIT)

const entryOf = ({ name, layers, isOneColor }: FileSign): Entry => {
  const meshed = layers.flatMap(({ mesh }, at) => (mesh ? [{ mesh, at }] : []))
  const fades = layers.flatMap(({ paint }, at) =>
    typeof paint === "number" ? [] : [fadeOf(paint, at)]
  )
  const meshes = meshed.map(({ at }, i) => `{ ${at}, ${MESH_SIDE}, ${meshName(name, i)} }`)
  return {
    name,
    side: SQUARE,
    layers: layers.map(({ commands }) => commands),
    meshes: meshed.map(({ mesh }) => mesh.map((ink) => hex(inP3(ink))).join(",")),
    fields: {
      layers: layers.map(coverOf).join(","),
      ...(!isOneColor && { inks: layers.map(({ paint }) => hex(inkOf(paint))).join(",") }),
      ...(fades.length && { fades: [...fades, "{ 0 }"].join(", ") }),
      ...(meshes.length && { meshes: [...meshes, "{ 0 }"].join(", ") })
    }
  }
}

const EVEN_ODD = 0x80
const coverOf = ({ alpha, isEvenOdd }: PaintedLayer): number =>
  Math.round(alpha * 100) + (isEvenOdd ? EVEN_ODD : 0)

const inkOf = (paint: number | Gradient): number =>
  typeof paint === "number" ? paint : paint.stops[0]!.ink
const hex = (ink: number): string => (ink ? `0x${ink.toString(16)}` : "0")

const place = ({ x, y }: Point): string =>
  `{ ${[x, y].map((v) => Number((v * UNIT).toFixed(1)) + 0).join(", ")} }`

const fadeOf = ({ stops, from, to, aside }: Gradient, layer: number): string => {
  const kept = fewer(stops)
  const inks = kept.map(({ at, ink, alpha }) => {
    const missing = Math.round((1 - alpha) * 255) * 2 ** 24
    return `{ ${Number(at.toFixed(3))}, ${hex(missing + ink)} }`
  })
  const rings = aside ? `, ${place(aside)}` : ""
  return `{ ${layer}, ${kept.length}, ${place(from)}, ${place(to)}, { ${inks.join(", ")} }${rings} }`
}

export const fileCatalog = (
  signs: ReadonlyArray<FileSign>,
  { fileNames, fileExtensions }: Associations
): string => {
  const names = new Set(signs.map(({ name }) => name))
  const oneColor = new Set(signs.filter((sign) => sign.isOneColor).map(({ name }) => name))
  const colorsOf = (sign: string): string => {
    if (oneColor.has(`file.${sign}`)) return "\\ttext"
    return names.has(`file.${sign}.light`) ? "\\tlight" : ""
  }
  const lines = (said: Readonly<Record<string, string>>): string =>
    Object.entries(said)
      .toSorted(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
      .map(([key, sign]) => `${key}\\t${sign}${colorsOf(sign)}\\n`)
      .join("")
  return [
    "/// Which sign each name and each ending of a file has: a line with the name and the sign. Then `light` when there is",
    "/// another one for a light background, and `text` when it has the color of the words beside it. Sorted by the bytes of",
    "/// the names. Made by design/icons. Don't edit it.",
    "namespace file_icons",
    "",
    `const NAMES: str = "${lines(fileNames)}"`,
    `const ENDINGS: str = "${lines(fileExtensions)}"`,
    ""
  ].join("\n")
}

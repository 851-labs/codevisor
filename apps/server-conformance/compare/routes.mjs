import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const PATHS = /["`](\/v1\/[\w:/.-]*\w)["`]/g

export const readingRoutes = (endpoints, source) => {
  const documented = endpoints.filter((line) => line.startsWith("GET /v1")).map(pathIn)
  const shapes = new Set(endpoints.map(pathIn).map(shapeOf))
  const unwritten = pathsInSource(source).filter((path) => !shapes.has(shapeOf(path)))
  return [...new Set([...documented, ...unwritten])].toSorted((a, b) => a.localeCompare(b))
}

export const writingRoutes = (endpoints) =>
  endpoints.filter((line) => !/^(GET|HEAD) /.test(line) && line.includes(" /v1"))

const pathIn = (line) => line.slice(line.indexOf(" ") + 1)
const shapeOf = (path) => path.replaceAll(/:\w+/g, ":")

const pathsInSource = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(({ name }) => /^(?!.*\.test\.).*\.ts$/.test(name))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
    .flatMap((text) => [...text.matchAll(PATHS)].map(([, path]) => path))

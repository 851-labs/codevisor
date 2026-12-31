import { createHash } from "node:crypto"
import { posix } from "node:path"

export function exampleTree(data) {
  const root = data.path
  const text = "export const greeting = 'Hello from Upstairs'\n"
  const file = (name, folder = root, directory = false) => ({
    name,
    path: posix.join(folder, name),
    isDirectory: directory,
    isSymbolicLink: false
  })
  const dir = file("Sources", root, true)
  const src = file("hello.ts", dir.path)
  const readme = file("README.md")
  const image = file("plaza.jpg")
  const entries = [readme, dir, file(".git", root, true), image]
  const listings = new Map([
    [root, entries],
    [dir.path, [src]]
  ])
  const documents = new Map([
    [src.path, text],
    [readme.path, "# Lake Studio\n\nWelcome to the remote workspace."]
  ])
  const calls = []
  const hooks = {}
  const get = data.get
  data.get = async (route) => {
    if (!route.startsWith("fs/")) return get(route)
    calls.push(route)
    const [endpoint, query] = route.split("?")
    const path = new URLSearchParams(query).get("path")
    if (endpoint === "fs/entries") {
      const result = { path, entries: listings.get(path) }
      hooks.list?.(result)
      return result
    }
    if (endpoint === "fs/document" && documents.has(path)) {
      const content = documents.get(path)
      const result = {
        path,
        content,
        size: Buffer.byteLength(content),
        version: createHash("sha256").update(content).digest("hex"),
        writable: true,
        reason: null
      }
      hooks.document?.(result)
      return result
    }
    throw new Error("Unexpected file call")
  }
  const writes = []
  data.saveDocument = async (route, body) => {
    const path = new URLSearchParams(route.split("?")[1]).get("path")
    writes.push({ route, body })
    const forced = await hooks.write?.(body)
    if (forced) return forced
    if (!documents.has(path)) return { status: 404, value: {} }
    if (body.version !== createHash("sha256").update(documents.get(path)).digest("hex"))
      return { status: 409, value: {} }
    documents.set(path, body.content)
    const receipt = { status: 200, value: await data.get(route) }
    hooks.saved?.(receipt)
    return receipt
  }
  return {
    root,
    file,
    text,
    dir,
    src,
    readme,
    image,
    entries,
    listings,
    documents,
    calls,
    hooks,
    writes
  }
}

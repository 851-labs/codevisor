import { createReadStream, existsSync, readFileSync, statSync } from "node:fs"
import { createServer } from "node:https"
import { join } from "node:path"

const [folder, certificate, key] = process.argv.slice(2)
if (key === undefined) throw new Error("usage: feed.mjs <folder> <certificate> <key>")

function fileFor(pathname) {
  if (pathname === "/appcast-arm64.xml") return { name: "appcast.xml", type: "application/xml" }
  if (/^\/server\/(stable|alpha)\.json$/.test(pathname))
    return { name: "server.json", type: "application/json" }
  const windows = /^\/rehearsal\/(\d+\/codevisor-server-windows-x64\.tar\.gz(?:\.sha256)?)$/.exec(
    pathname
  )
  if (windows) return { name: windows[1], type: "application/octet-stream" }
  const archive = /^\/rehearsal\/(Codevisor-\d+\.zip|codevisor-server-\d+\.tar\.gz)$/.exec(pathname)
  return archive === null ? undefined : { name: archive[1], type: "application/octet-stream" }
}

const server = createServer(
  { cert: readFileSync(certificate), key: readFileSync(key) },
  (request, response) => {
    const { pathname } = new URL(request.url, "https://localhost")
    const file = fileFor(pathname)
    console.log(
      `${new Date().toISOString()} ${request.method} ${pathname} ${file === undefined ? 404 : 200}`
    )
    if (file === undefined) {
      response.writeHead(404).end()
      return
    }
    const path = join(folder, file.name)
    if (!existsSync(path)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { "content-type": file.type, "content-length": statSync(path).size })
    if (request.method === "HEAD") response.end()
    else createReadStream(path).pipe(response)
  }
)
server.listen(443, "127.0.0.1", () => console.log("The feed is up"))

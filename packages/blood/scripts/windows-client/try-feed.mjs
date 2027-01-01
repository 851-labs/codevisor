import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { cpSync, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer as createProxy } from "node:http"
import { createServer } from "node:https"
import { connect } from "node:net"
import { join } from "node:path"

import { describePackage, signedFeed } from "../../../../scripts/release/blood-app/update-feed.mjs"
import { FEED_PORT, keys, out, starter } from "./try-person.mjs"

const HOST = "updates.codevisor.dev"
const TAR = `${process.env.SystemRoot}\\System32\\tar.exe`

export async function openFeed() {
  const folder = join(out, "feed")
  mkdirSync(join(folder, "blood"), { recursive: true })
  const { privateKey, publicKey } = JSON.parse(readFileSync(join(keys, "feed-key.json"), "utf8"))
  const [key, cert] = ["feed-host.pem", "feed-certificate.pem"].map((name) => readFileSync(join(keys, name)))
  const server = createServer({ key, cert }, (request, response) => answer(folder, request.url, response))
  await once(server.listen(0, "127.0.0.1"), "listening")
  const proxy = createProxy((_request, response) => response.writeHead(404).end())
  proxy.on("connect", (request, socket) => lead(request.url, socket, server.address().port))
  await once(proxy.listen(FEED_PORT, "127.0.0.1"), "listening")
  return {
    publish(build, behavior) {
      const archive = pack(folder, build, behavior)
      const packed = describePackage(`windows-${process.arch}-app=${join(folder, archive)}=https://${HOST}/${archive}`)
      writeFileSync(join(folder, "blood/stable.json"), signedFeed({ version: `9.9.${build}`, build, packages: [packed] }, privateKey, publicKey))
    },
    close() {
      for (const one of [server, proxy]) {
        one.close()
        one.closeAllConnections()
      }
      rmSync(folder, { recursive: true })
    }
  }
}

function lead(wanted, socket, port) {
  if (wanted !== `${HOST}:443`) {
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n")
    return
  }
  const behind = connect(port, "127.0.0.1", () => {
    socket.write("HTTP/1.1 200 OK\r\n\r\n")
    socket.pipe(behind).pipe(socket)
  })
  for (const one of [socket, behind]) one.on("error", () => one.destroy())
}

function answer(folder, url, response) {
  const path = join(folder, url)
  if (!existsSync(path)) {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, { "content-length": statSync(path).size })
  createReadStream(path).pipe(response)
}

function pack(folder, build, behavior) {
  const name = `codevisor-${build}`
  const version = join(folder, name)
  cpSync(join(out, "payload"), version, { recursive: true })
  const about = JSON.parse(readFileSync(join(version, "BUILD.json"), "utf8"))
  writeFileSync(join(version, "BUILD.json"), JSON.stringify({ ...about, version: `9.9.${build}`, buildNumber: build }))
  writeFileSync(join(version, "VERSION"), `9.9.${build}\n`)
  if (behavior === "crashes") copyFileSync(starter, join(version, "bin/Codevisor.exe"))
  execFileSync(TAR, ["-cf", join(folder, `${name}.tar`), "-C", folder, name])
  rmSync(version, { recursive: true })
  return `${name}.tar`
}

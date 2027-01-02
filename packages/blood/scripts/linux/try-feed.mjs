import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer as createProxy } from "node:http"
import { createServer } from "node:https"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describePackage, signedFeed } from "../../../../scripts/release/blood-app/update-feed.mjs"
import { FEED_PORT, PACKAGED, buildIn, tools } from "./try-person.mjs"

const HOST = "updates.codevisor.dev"
const PROGRAMS = { app: "bin/codevisor-app", server: "bin/codevisor-server" }

export async function openFeed() {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-feed-"))
  const publicKey = JSON.parse(readFileSync(join(PACKAGED, "BUILD.json"), "utf8")).updateKey
  const [privateKey, key, cert] = ["feed-key", "feed-host.pem", "feed-certificate.pem"].map((name) => readFileSync(join(tools, name), "utf8"))
  const server = createServer({ key, cert }, (request, response) => answer(folder, request.url, response))
  await once(server.listen(0, "127.0.0.1"), "listening")
  const proxy = createProxy((_request, response) => response.writeHead(404).end())
  proxy.on("connect", (request, socket) => lead(request.url, socket, server.address().port))
  await once(proxy.listen(FEED_PORT, "127.0.0.1"), "listening")
  return {
    publish(what, build, behavior) {
      const archive = pack(folder, what, build, behavior)
      const packed = describePackage(`linux-${process.arch}-${what}=${join(folder, archive)}=https://${HOST}/${archive}`)
      mkdirSync(join(folder, "blood"), { recursive: true })
      const release = { version: `9.9.${build}`, build, packages: [packed] }
      writeFileSync(join(folder, "blood/stable.json"), signedFeed(release, privateKey, publicKey))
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

function pack(folder, what, build, behavior) {
  const name = `codevisor-${build}`
  const archive = join(folder, `${name}.tar`)
  const about = JSON.parse(readFileSync(join(PACKAGED, "BUILD.json"), "utf8"))
  const changed = { "BUILD.json": JSON.stringify({ ...about, version: `9.9.${build}`, buildNumber: build }) }
  if (behavior === "crashes") changed[PROGRAMS[what]] = "#!/bin/sh\nexit 1\n"
  for (const [file, text] of Object.entries(changed)) {
    mkdirSync(join(folder, name, "bin"), { recursive: true })
    writeFileSync(join(folder, name, file), text, { mode: 0o755 })
  }
  if (buildIn(join(folder, name)) !== build) throw new Error(`${name} isn't ${build}`)
  const top = what === "app" ? name : "."
  const rename = `--transform=s,^package,${top},S;s,^${name},${top},S`
  const leftOut = Object.keys(changed).map((file) => `--exclude=package/${file}`)
  const files = Object.keys(changed).map((file) => `${name}/${file}`)
  execFileSync("tar", ["-cf", archive, rename, ...leftOut, "-C", join(PACKAGED, ".."), "package", "-C", folder, ...files])
  return `${name}.tar`
}

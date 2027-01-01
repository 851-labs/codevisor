import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer as createProxy } from "node:http"
import { createServer } from "node:https"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describePackage, signedFeed } from "../../../../scripts/release/blood-app/update-feed.mjs"
import { PACKAGED, buildIn } from "./try-person.mjs"

const HOST = "updates.codevisor.dev"
const SYSTEM = `linux-${process.arch}-app`

export async function openFeed() {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-feed-"))
  const publicKey = JSON.parse(readFileSync(join(PACKAGED, "BUILD.json"), "utf8")).updateKey
  const privateKey = readFileSync(join(import.meta.dirname, "../../../../feed-key"), "utf8")
  const [key, certificate] = ["key.pem", "certificate.pem"].map((name) => join(folder, name))
  const about = `-x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=${HOST} -addext subjectAltName=DNS:${HOST}`
  execFileSync("openssl", ["req", ...about.split(" "), "-keyout", key, "-out", certificate], { stdio: "ignore" })
  const server = createServer({ key: readFileSync(key), cert: readFileSync(certificate) }, (request, response) => answer(folder, request.url, response))
  await once(server.listen(0, "127.0.0.1"), "listening")
  const proxy = createProxy((_request, response) => response.writeHead(404).end())
  proxy.on("connect", (request, socket) => lead(request.url, socket, server.address().port))
  await once(proxy.listen(0, "127.0.0.1"), "listening")
  return {
    settings: { HTTPS_PROXY: `http://127.0.0.1:${proxy.address().port}`, CURL_CA_BUNDLE: certificate },
    publish(build, behavior) {
      const archive = pack(folder, build, behavior)
      const packed = describePackage(`${SYSTEM}=${join(folder, archive)}=https://${HOST}/${archive}`)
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

function pack(folder, build, behavior) {
  const name = `codevisor-${build}`
  const archive = join(folder, `${name}.tar`)
  const about = JSON.parse(readFileSync(join(PACKAGED, "BUILD.json"), "utf8"))
  const changed = { "BUILD.json": JSON.stringify({ ...about, version: `9.9.${build}`, buildNumber: build }) }
  if (behavior === "crashes") changed["bin/codevisor-app"] = "#!/bin/sh\nexit 1\n"
  const leftOut = Object.keys(changed).map((file) => `--exclude=app/${file}`)
  execFileSync("tar", ["-cf", archive, `--transform=s,^app,${name},`, ...leftOut, "-C", join(PACKAGED, ".."), "app"])
  for (const [file, text] of Object.entries(changed)) {
    mkdirSync(join(folder, name, "bin"), { recursive: true })
    writeFileSync(join(folder, name, file), text, { mode: 0o755 })
    execFileSync("tar", ["-rf", archive, "-C", folder, `${name}/${file}`])
  }
  if (buildIn(join(folder, name)) !== build) throw new Error(`${name} isn't ${build}`)
  return `${name}.tar`
}

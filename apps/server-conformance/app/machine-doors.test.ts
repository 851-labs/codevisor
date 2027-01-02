import { createServer, request, type IncomingMessage, type RequestListener } from "node:http"
import { connect, type Socket } from "node:net"
import { text as wholeText } from "node:stream/consumers"

import { makeOpenApiDocument } from "@codevisor/api"
import {
  jsonRequest,
  makeServices,
  start,
  startWithApp
} from "@codevisor/server/src/test-support.js"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { portOf, shaped } from "./reading.js"

interface Session {
  readonly username: string
  readonly password: string
}

interface Answer {
  readonly status: number
  readonly headers: IncomingMessage["headers"]
  readonly text: string
}

const listening = async (
  listener: RequestListener,
  { host, port = 0 }: { host: string; port?: number } = { host: "127.0.0.1" }
): Promise<{ port: number; site: ReturnType<typeof createServer> }> => {
  const site = createServer(listener)
  await new Promise<void>((resolve) => site.listen(port, host, resolve))
  onTestFinished(() => {
    site.closeAllConnections()
    site.close()
  })
  return { port: portOf(site), site }
}

const openProxy = async () => {
  const { server } = await start()
  const session = shaped<Session>(
    (await jsonRequest(server, "/v1/browser/proxy-session", { method: "POST" })).body
  )
  const pass = `Basic ${Buffer.from(`${session.username}:${session.password}`).toString("base64")}`
  return { server, pass }
}

const through = (
  port: number,
  pass: string,
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: ReadonlyArray<string> } = {}
): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const asked = request(
      {
        host: "127.0.0.1",
        port,
        path: url,
        method: options.method ?? "GET",
        agent: false,
        headers: { "Proxy-Authorization": pass, ...options.headers }
      },
      (response) => {
        let text = ""
        response.setEncoding("utf8")
        response.on("data", (chunk: string) => (text += chunk))
        response.on("end", () =>
          resolve({ status: response.statusCode!, headers: response.headers, text })
        )
      }
    )
    asked.on("error", reject)
    for (const piece of options.body ?? []) asked.write(piece)
    asked.end()
  })

const tunnel = (
  port: number,
  pass: string,
  authority: string
): Promise<{ status: number; socket: Socket }> =>
  new Promise((resolve, reject) => {
    const asked = request({
      host: "127.0.0.1",
      port,
      method: "CONNECT",
      path: authority,
      headers: { "Proxy-Authorization": pass }
    })
    asked.on("error", reject)
    asked.on("connect", (response, socket) => resolve({ status: response.statusCode!, socket }))
    asked.end()
  })

interface Room {
  readonly usedBytes: number
  readonly totalBytes: number
}

interface Stats {
  readonly memory: Room
  readonly disk: Room
  readonly uptimeSeconds: number
}

describe("browser proxy", () => {
  it("forwards requests, bodies and answers without its own headers", async () => {
    const seen: Array<{ url: string; headers: IncomingMessage["headers"]; body: string }> = []
    const { port } = await listening(async (asked, answer) => {
      let body = ""
      for await (const chunk of asked) body += String(chunk)
      seen.push({ url: asked.url!, headers: asked.headers, body })
      answer.writeHead(asked.url === "/missing" ? 404 : 200, {
        "Set-Cookie": ["a=1", "b=2"],
        ...(asked.url === "/sized" ? { "Content-Length": "5" } : {})
      })
      answer.write("hel")
      answer.end("lo")
    })
    const { server, pass } = await openProxy()

    const chunked = await through(server.port, pass, `http://localhost:${port}/page?q=1`)
    expect(chunked).toMatchObject({ status: 200, text: "hello" })
    expect(chunked.headers["set-cookie"]).toEqual(["a=1", "b=2"])
    expect(await through(server.port, pass, `http://127.0.0.1:${port}/sized`)).toMatchObject({
      text: "hello",
      headers: { "content-length": "5" }
    })
    expect(
      await through(server.port, pass, `http://ipv4-127-0-0-1.proxy.localhost:${port}/missing`, {
        method: "POST",
        body: ["one ", "two"]
      })
    ).toMatchObject({ status: 404 })

    expect(seen.map(({ url, body }) => ({ url, body }))).toEqual([
      { url: "/page?q=1", body: "" },
      { url: "/sized", body: "" },
      { url: "/missing", body: "one two" }
    ])
    expect(seen[0]?.headers).toMatchObject({ host: `localhost:${port}` })
    expect(seen[0]?.headers).not.toHaveProperty("proxy-authorization")
  })

  it("doesn't pass on a site's own demand for a proxy password", async () => {
    const { port } = await listening((_asked, answer) => {
      answer.writeHead(407, { "Proxy-Authenticate": 'Basic realm="Codevisor browser"' }).end("no")
    })
    const { server, pass } = await openProxy()

    const answer = await through(server.port, pass, `http://localhost:${port}/`)
    expect(answer).toMatchObject({ status: 502, text: "" })
    expect(answer.headers).not.toHaveProperty("proxy-authenticate")
  })

  it.each([
    { name: "finds a site of this computer that listens on ::1 only", hasOther: false },
    { name: "takes the site on ::1 when another one has its port on 127.0.0.1", hasOther: true }
  ])("$name", async ({ hasOther }) => {
    const { port, site } = await listening((_asked, answer) => answer.end("here"), { host: "::1" })
    site.on("upgrade", (_asked, socket) =>
      socket.end(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"
      )
    )
    if (hasOther)
      await listening((_asked, answer) => answer.end("other"), { host: "127.0.0.1", port })
    const { server, pass } = await openProxy()

    const url = `http://localhost:${port}/`
    expect(await through(server.port, pass, url)).toMatchObject({ status: 200, text: "here" })
    const { status, socket } = await tunnel(server.port, pass, `localhost:${port}`)
    socket.write(`GET / HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`)
    expect({ status, said: await wholeText(socket) }).toMatchObject({
      status: 200,
      said: expect.stringContaining("here")
    })
    const headers = { "Proxy-Authorization": pass, Connection: "Upgrade", Upgrade: "websocket" }
    const upgraded = await new Promise<number | undefined>((resolve, reject) =>
      request({ host: "127.0.0.1", port: server.port, path: url, headers })
        .on("error", reject)
        .on("response", (answer) => resolve(answer.statusCode))
        .on("upgrade", (answer) => resolve(answer.statusCode))
        .end()
    )
    expect(upgraded).toBe(101)
  })

  it("carries bytes both ways through a tunnel until either side ends", async () => {
    const { port, site } = await listening((_asked, answer) => answer.end("tunnelled"))
    const { server, pass } = await openProxy()

    const { status, socket } = await tunnel(server.port, pass, `localhost:${port}`)
    expect(status).toBe(200)
    let heard = ""
    socket.setEncoding("utf8")
    socket.on("data", (chunk: string) => (heard += chunk))
    socket.write("GET / HTTP/1.1\r\nHost: site\r\nConnection: close\r\n\r\n")
    await vi.waitFor(() => expect(heard).toContain("tunnelled"), { timeout: 3_000 })
    await vi.waitFor(() => expect(socket.readableEnded || socket.destroyed).toBe(true), {
      timeout: 3_000
    })
    expect(site.listening).toBe(true)
  })

  it("passes a WebSocket upgrade on", async () => {
    const { port, site } = await listening((_asked, answer) => answer.end())
    site.on("upgrade", (asked, socket) => {
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: ${asked.headers.upgrade}\r\n\r\nhi`
      )
      socket.pipe(socket)
    })
    const { server, pass } = await openProxy()

    const socket = connect(server.port, "127.0.0.1")
    onTestFinished(() => void socket.destroy())
    let heard = ""
    socket.setEncoding("utf8")
    socket.on("data", (chunk: string) => (heard += chunk))
    socket.write(
      `GET http://localhost:${port}/live HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nProxy-Authorization: ${pass}\r\n\r\n`
    )
    await vi.waitFor(() => expect(heard).toMatch(/^HTTP\/1\.1 101 [^]*hi$/), { timeout: 3_000 })
    socket.write("echo")
    await vi.waitFor(() => expect(heard.endsWith("hiecho")).toBe(true), { timeout: 3_000 })
  })

  it("says why a site could not be reached and refuses its own port", async () => {
    const { port, site } = await listening((_asked, answer) => answer.end())
    site.close()
    const { server, pass } = await openProxy()

    expect(await through(server.port, pass, `http://localhost:${port}/`)).toMatchObject({
      status: 502
    })
    expect((await tunnel(server.port, pass, "no-such-host.invalid:443")).status).toBe(502)
    const reasonFor = async (authority: string) =>
      (await jsonRequest(server, `/v1/browser/proxy-failure?authority=${authority}`)).body
    expect(await reasonFor(`localhost:${port}`)).toEqual({ failure: "refused" })
    expect(await reasonFor("no-such-host.invalid:443")).toEqual({ failure: "dns" })

    expect((await tunnel(server.port, pass, `localhost:${server.port}`)).status).toBe(403)
    expect((await tunnel(server.port, pass, "localhost")).status).toBe(400)
    expect(await through(server.port, "Basic wrong", `http://localhost:${port}/`)).toMatchObject({
      status: 407,
      headers: { "proxy-authenticate": 'Basic realm="Codevisor browser"' }
    })
  })
})

describe("machine details", () => {
  it("measures the machine", async () => {
    const { services } = await makeServices("server-a")
    const machineStats = { read: () => Promise.reject(new Error("unused")), stop: () => undefined }
    const server = await startWithApp({ ...services, machineStats })
    await vi.waitFor(
      async () =>
        expect((await jsonRequest(server, "/v1/machine/stats")).body).toMatchObject({
          cpu: {
            cores: expect.any(Number),
            usedPercent: expect.any(Number),
            history: [{ usedPercent: expect.any(Number) }]
          }
        }),
      { timeout: 6_000, interval: 200 }
    )
    const { body } = await jsonRequest(server, "/v1/machine/stats")
    const { memory, disk, uptimeSeconds } = shaped<Stats>(body)
    expect(memory.usedBytes).toBeGreaterThan(0)
    expect(memory.usedBytes).toBeLessThanOrEqual(memory.totalBytes)
    expect(disk.usedBytes).toBeLessThan(disk.totalBytes)
    expect(uptimeSeconds).toBeGreaterThan(0)
  })

  it("serves the API document", async () => {
    const { server } = await start()
    const { status, body } = await jsonRequest(server, "/v1/openapi.json")
    const version = shaped<{ info: { version: string } }>(body).info.version
    expect(status).toBe(200)
    expect(body).toEqual(JSON.parse(JSON.stringify(makeOpenApiDocument(version))))
  })
})

describe("sign-in pages", () => {
  it("shows a waiting page, then sends the browser on or explains the failure", async () => {
    const { server } = await start()
    const ticket = "ticket-0123456789abcdef"
    const page = await fetch(
      `${server.url}/v1/sign-in/${ticket}?name=Linear%20%3Cb%3E&app=codevisor`
    )
    const text = await page.text()
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(text).toContain("<title>Signing in to Linear &lt;b&gt;…</title>")
    expect(text).toContain(`content="0;url=/v1/sign-in/${ticket}/continue?app=codevisor"`)
    expect((await fetch(`${server.url}/v1/sign-in/short`)).status).toBe(404)
    expect(
      await (await fetch(`${server.url}/v1/mcps/oauth/complete?app=codevisor-dev`)).text()
    ).toContain('location.href = "codevisor-dev://signed-in"')
  })
})

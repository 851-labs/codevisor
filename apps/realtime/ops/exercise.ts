import { createHash } from "node:crypto"

import { z } from "zod"

import type { Origins } from "./fly.js"

export interface ExerciseIo {
  readonly origins: Origins
  readonly log: (line: string) => void
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
}

const DevLogin = z.object({ token: z.string().min(1) })
const Session = z.object({ user: z.object({ email: z.string() }) })

export const exercise = async (io: ExerciseIo): Promise<void> => {
  const { host, flyOrigin } = io.origins
  const problems: string[] = []
  const check = async (what: string, run: () => Promise<string | undefined>) => {
    const problem = await run().catch((cause: unknown) => `threw ${messageOf(cause)}`)
    io.log(
      `${problem === undefined ? "ok" : "PROBLEM"}: ${what}${problem === undefined ? "" : ` (${problem})`}`
    )
    if (problem !== undefined) problems.push(what)
  }
  const token = await signIn(host)
  await check("sign-in sets a session cookie through the forward", async () =>
    token.cookie ? undefined : "no set-cookie"
  )
  await check("get-session finds the user through the forward", async () => {
    const response = await fetch(`${host}/api/auth/get-session`, {
      headers: { authorization: `Bearer ${token.value}` }
    })
    const session = Session.safeParse(await response.json().catch(() => null))
    return session.success ? undefined : `answered ${response.status}`
  })
  await check(
    "an old client's /connect exchanges its session for a ticket and reaches its hub",
    () => connectOnce(host, token.value, io)
  )
  await check("the plugin catalog downloads byte for byte as from Fly", async () => {
    const [through, direct] = await Promise.all([
      digest(`${host}/v0/servers`),
      digest(`${flyOrigin}/v0/servers`)
    ])
    return through === direct ? undefined : `through ${through}, direct ${direct}`
  })
  await check("a 1 MB upload gets the same answer as straight to Fly", async () => {
    const [through, direct] = await Promise.all([
      upload(host, token.value),
      upload(flyOrigin, token.value)
    ])
    return through === direct && through !== 502 && through !== 503
      ? undefined
      : `through ${through}, direct ${direct}`
  })
  await check("GitHub sign-in starts: redirect to GitHub with a state cookie", async () => {
    const response = await fetch(`${host}/login/github?redirect=/auth/handoff`, {
      redirect: "manual"
    })
    const location = response.headers.get("location") ?? ""
    const cookie = response.headers.getSetCookie().length > 0
    return location.startsWith("https://github.com/login/oauth/authorize") && cookie
      ? undefined
      : `answered ${response.status} to ${location.slice(0, 80)} (cookie: ${cookie})`
  })
  if (problems.length > 0) throw new Error(`Exercise failed: ${problems.join("; ")}`)
}

export const holdConnection = async (io: ExerciseIo, seconds: number): Promise<void> => {
  const token = await signIn(io.origins.flyOrigin)
  const deadline = io.now() + seconds * 1_000
  let drops = 0
  let longestOutageMs = 0
  while (io.now() < deadline) {
    const opened = await openSocket(io.origins.host, token.value)
    if (opened.socket === undefined) {
      io.log(`${new Date(io.now()).toISOString()} connect refused: ${opened.reason}`)
      await io.sleep(1_000)
      continue
    }
    io.log(`${new Date(io.now()).toISOString()} connected`)
    const closedAt = await new Promise<number>((resolve) => {
      const stop = setTimeout(
        () => {
          resolve(Number.NaN)
          opened.socket.close()
        },
        Math.max(0, deadline - io.now())
      )
      opened.socket.addEventListener("close", (event) => {
        clearTimeout(stop)
        io.log(`${new Date(io.now()).toISOString()} closed ${event.code} ${event.reason}`)
        resolve(io.now())
      })
    })
    if (Number.isNaN(closedAt)) break
    drops += 1
    const reconnected = await reconnect(io, token.value, deadline)
    longestOutageMs = Math.max(longestOutageMs, reconnected - closedAt)
  }
  io.log(`hold: ${drops} drops, longest time without a connection ${longestOutageMs} ms`)
}

const reconnect = async (io: ExerciseIo, token: string, deadline: number): Promise<number> => {
  while (io.now() < deadline) {
    const probe = await openSocket(io.origins.host, token)
    if (probe.socket !== undefined) {
      probe.socket.close()
      return io.now()
    }
    await io.sleep(250)
  }
  return io.now()
}

const signIn = async (host: string) => {
  const response = await fetch(`${host}/dev/login`, { method: "POST" })
  const body = DevLogin.parse(await response.json())
  return { value: body.token, cookie: response.headers.getSetCookie().length > 0 }
}

const connectOnce = async (
  host: string,
  token: string,
  io: ExerciseIo
): Promise<string | undefined> => {
  const opened = await openSocket(host, token)
  if (opened.socket === undefined) return opened.reason
  let closed: string | undefined
  opened.socket.addEventListener(
    "close",
    (event) => (closed = `closed ${event.code} ${event.reason}`)
  )
  await io.sleep(2_000)
  const outcome = closed
  opened.socket.close()
  return outcome
}

type Opened =
  | { readonly socket: WebSocket; readonly reason?: undefined }
  | { readonly socket?: undefined; readonly reason: string }

const openSocket = (host: string, token: string): Promise<Opened> =>
  new Promise((resolve) => {
    const url = `${host.replace(/^http/, "ws")}/connect?token=${encodeURIComponent(token)}`
    const socket = new WebSocket(url)
    const timer = setTimeout(() => {
      socket.close()
      resolve({ reason: "no upgrade within 10 s" })
    }, 10_000)
    socket.addEventListener("open", () => {
      clearTimeout(timer)
      resolve({ socket })
    })
    socket.addEventListener("error", () => {
      clearTimeout(timer)
      resolve({ reason: "the upgrade failed" })
    })
  })

const digest = async (url: string): Promise<string> => {
  const response = await fetch(url)
  const bytes = Buffer.from(await response.arrayBuffer())
  return `${response.status} ${bytes.length} bytes ${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}`
}

const upload = async (origin: string, token: string): Promise<number> => {
  const response = await fetch(`${origin}/api/plugins/reports`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ padding: "x".repeat(1_000_000) })
  })
  await response.arrayBuffer()
  return response.status
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

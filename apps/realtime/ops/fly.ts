import { lookup } from "node:dns/promises"
import { connect } from "node:tls"

import { CUTOVER, type Fly, type Probe, type ProbeResult } from "./model.js"
import { run } from "./processes.js"

const flyctl = (args: ReadonlyArray<string>, input?: string) =>
  run("flyctl", args, input === undefined ? {} : { input })

export const flyctlFly = (): Fly => {
  return {
    secretNames: async () =>
      secretNames(await flyctl(["secrets", "list", "--app", CUTOVER.flyApp, "--json"])),
    stageSecret: async (name, value) => {
      await flyctl(
        ["secrets", "import", "--stage", "--app", CUTOVER.flyApp],
        `${name}="""${value}"""`
      )
    },
    applySecrets: async () => {
      await flyctl(["secrets", "deploy", "--app", CUTOVER.flyApp])
    },
    certificateChallenge: async () => {
      await flyctl(["certs", "add", CUTOVER.host, "--app", CUTOVER.flyApp]).catch(() => "")
      return acmeChallenge(await flyctl(["certs", "setup", CUTOVER.host, "--app", CUTOVER.flyApp]))
    },
    servesHostCertificate: () => servesValidCertificate(CUTOVER.flyOrigin, CUTOVER.host)
  }
}

export const httpsProbe = (): Probe => ({
  host: (path) => probe(`https://${CUTOVER.host}${path}`),
  flyOrigin: (path) => probe(`https://${CUTOVER.flyOrigin}${path}`)
})

export const secretNames = (json: string): string[] => {
  const parsed = JSON.parse(json) as unknown
  return (Array.isArray(parsed) ? parsed : [])
    .map((secret) => Reflect.get(Object(secret), "name") ?? Reflect.get(Object(secret), "Name"))
    .filter((name): name is string => typeof name === "string")
}

export const acmeChallenge = (instructions: string) => {
  const match =
    /(_acme-challenge\.[a-z0-9.-]+?)\.?\s+(?:IN\s+)?CNAME\s+([a-z0-9.-]+\.flydns\.net)\.?/i.exec(
      instructions
    )
  if (match === null) {
    throw new Error(
      `Couldn't read the DNS-01 record from \`flyctl certs setup ${CUTOVER.host}\`; add it by hand`
    )
  }
  return { name: match[1]!, target: match[2]! }
}

const probe = async (url: string): Promise<ProbeResult> => {
  const separator = url.includes("?") ? "&" : "?"
  const response = await fetch(`${url}${separator}probe=${Date.now()}`, {
    headers: { "cache-control": "no-cache" },
    signal: AbortSignal.timeout(10_000)
  })
  const text = await response.text()
  return { status: response.status, body: parsed(text) }
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

const servesValidCertificate = async (origin: string, servername: string): Promise<boolean> => {
  const { address } = await lookup(origin)
  return new Promise((resolve) => {
    const socket = connect({
      host: address,
      port: 443,
      servername,
      rejectUnauthorized: true,
      timeout: 10_000
    })
    socket.once("secureConnect", () => {
      socket.end()
      resolve(true)
    })
    socket.once("error", () => resolve(false))
    socket.once("timeout", () => {
      socket.destroy()
      resolve(false)
    })
  })
}

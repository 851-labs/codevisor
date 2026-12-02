import { lookup } from "node:dns/promises"
import { connect } from "node:tls"

import { z } from "zod"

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
      const added = await flyctl([
        "certs",
        "add",
        CUTOVER.host,
        "--app",
        CUTOVER.flyApp,
        "--json"
      ]).catch(() => flyctl(["certs", "show", CUTOVER.host, "--app", CUTOVER.flyApp, "--json"]))
      return acmeChallenge(added)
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

export const acmeChallenge = (certificateJson: string) => {
  const challenge = AcmeChallenge.safeParse(JSON.parse(certificateJson)).data?.dns_requirements
    .acme_challenge
  if (challenge === undefined) {
    throw new Error(
      `flyctl didn't report the DNS-01 record for ${CUTOVER.host}; run \`flyctl certs setup ${CUTOVER.host}\` and add it by hand`
    )
  }
  return challenge
}

const AcmeChallenge = z.object({
  dns_requirements: z.object({
    acme_challenge: z.object({ name: z.string().min(1), target: z.string().min(1) })
  })
})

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

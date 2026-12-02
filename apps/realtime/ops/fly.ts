import { lookup } from "node:dns/promises"
import { request } from "node:https"
import { connect } from "node:tls"

import { z } from "zod"

import type { AcmeChallenge, ApiHostFly } from "./api-host.js"
import type { Probe, ProbeResult, Target } from "./model.js"
import { run } from "./processes.js"

export interface Origins {
  readonly host: string
  readonly flyOrigin: string
}

export const originsOf = (target: Target): Origins => ({
  host: `https://${target.host}`,
  flyOrigin: `https://${target.flyOrigin}`
})

export const httpsProbe = (origins: Origins): Probe => ({
  host: (path) => probe(`${origins.host}${path}`),
  flyOrigin: (path, headers) => probe(`${origins.flyOrigin}${path}`, headers)
})

export const forwardTiming = (serverTiming: string | null): number | undefined => {
  const match = /cloud-forward;dur=(\d+(?:\.\d+)?)/.exec(serverTiming ?? "")
  return match === null ? undefined : Number(match[1])
}

const probe = async (
  url: string,
  headers: Readonly<Record<string, string>> = {}
): Promise<ProbeResult> => {
  const separator = url.includes("?") ? "&" : "?"
  const response = await fetch(`${url}${separator}probe=${Date.now()}`, {
    headers: { "cache-control": "no-cache", ...headers },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000)
  })
  const text = await response.text()
  const timing = forwardTiming(response.headers.get("server-timing"))
  return {
    status: response.status,
    body: parsed(text),
    ...(timing === undefined ? {} : { timing })
  }
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export const flyctlApiHost = (target: Target): ApiHostFly => ({
  addCertificate: async () => {
    const shown = await run("flyctl", [
      "certs",
      "add",
      target.apiHost,
      "--app",
      target.flyApp,
      "--json"
    ]).catch(() =>
      run("flyctl", ["certs", "show", target.apiHost, "--app", target.flyApp, "--json"])
    )
    return acmeChallenge(shown, target.apiHost)
  },
  servesCertificate: async () => servesCertificate(target.flyOrigin, target.apiHost),
  removeCertificate: async () => {
    await run("flyctl", ["certs", "remove", target.apiHost, "--app", target.flyApp, "--yes"]).catch(
      (cause: unknown) => {
        if (!String(cause).includes("not found")) throw cause
      }
    )
  },
  setEdgeSecret: async (secret) => {
    await run("flyctl", ["secrets", "import", "--app", target.flyApp], {
      input: `EDGE_SECRET="""${secret}"""\n`
    })
  }
})

export const pinnedProbe =
  (host: string, address: () => Promise<string>) =>
  async (path: string): Promise<ProbeResult> => {
    const ip = await address()
    return new Promise((resolve, reject) => {
      const outgoing = request(
        {
          host: ip,
          servername: host,
          path: `${path}?probe=${Date.now()}`,
          headers: { host },
          timeout: 10_000
        },
        (response) => {
          let text = ""
          response.on("data", (chunk) => (text += String(chunk)))
          response.on("end", () =>
            resolve({ status: response.statusCode ?? 0, body: parsed(text) })
          )
        }
      )
      outgoing.on("error", reject)
      outgoing.on("timeout", () => outgoing.destroy(new Error(`${host}${path} timed out`)))
      outgoing.end()
    })
  }

export const acmeChallenge = (certificateJson: string, host: string): AcmeChallenge => {
  const parsedJson: unknown = JSON.parse(certificateJson)
  const challenge = AcmeJson.safeParse(parsedJson).data?.dns_requirements.acme_challenge
  if (challenge === undefined) {
    throw new Error(
      `flyctl didn't report the DNS-01 record for ${host}; run \`flyctl certs setup ${host}\``
    )
  }
  return { name: challenge.name.replace(/\.$/, ""), target: challenge.target.replace(/\.$/, "") }
}

const AcmeJson = z.object({
  dns_requirements: z.object({
    acme_challenge: z.object({ name: z.string().min(1), target: z.string().min(1) })
  })
})

const servesCertificate = async (origin: string, servername: string): Promise<boolean> => {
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

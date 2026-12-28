import { lookup } from "node:dns"
import { BlockList, isIP, type LookupFunction } from "node:net"

import { Agent } from "undici"

const maxResponseBytes = 16 * 1024 * 1024

export const pluginUrl = (input: string) => {
  const url = new URL(input)
  const host = url.hostname
  const allowed =
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    host.includes(".") &&
    !host.startsWith("[") &&
    !isIP(host)
  if (!allowed) throw new Error("A public HTTPS plugin URL is required")
  return url
}

export const pluginNetwork = (signal: AbortSignal) => {
  const dispatcher = new Agent({
    connect: { lookup: publicLookup },
    maxResponseSize: maxResponseBytes
  })
  let remaining = maxResponseBytes
  const request: typeof fetch = async (input, init) => {
    const target = input instanceof Request ? input.url : String(input)
    pluginUrl(target)
    const scope = init?.signal ? AbortSignal.any([signal, init.signal]) : signal
    scope.throwIfAborted()
    const options = { ...init, signal: scope, redirect: "error" as const, dispatcher }
    const response = await fetch(input, options)
    if (!response.body) return response

    const limited = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          remaining -= chunk.byteLength
          if (remaining < 0) throw new Error("Plugin response too large")
          controller.enqueue(chunk)
        }
      })
    )
    return new Response(limited, {
      headers: response.headers,
      status: response.status,
      statusText: response.statusText
    })
  }
  return { request, close: () => dispatcher.destroy() }
}

const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, answers) => {
    if (error) return callback(error, [])
    const addresses = answers.filter(({ address, family }) => publicAddress(address, family))
    const first = addresses[0]
    if (!first) return callback(new Error("No public plugin address"), [])
    if (options.all) return callback(null, addresses)
    callback(null, first.address, first.family)
  })
}

const publicAddress = (address: string, family: number) => {
  if (family === 4) return !reserved.check(address, "ipv4")
  return family === 6 && unicast.check(address, "ipv6") && !reserved.check(address, "ipv6")
}

const unicast = new BlockList()
unicast.addSubnet("2000::", 3, "ipv6")

const reserved = new BlockList()
for (const [ip, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3]
] as const)
  reserved.addSubnet(ip, bits, "ipv4")
reserved.addSubnet("2001::", 23, "ipv6")
reserved.addSubnet("2001:db8::", 32, "ipv6")
reserved.addSubnet("2002::", 16, "ipv6")
reserved.addSubnet("3fff::", 20, "ipv6")

import { timingSafeEqual } from "node:crypto"
import { BlockList, isIPv6 } from "node:net"

import { EDGE_TRUSTED_HEADER } from "../edge-trust.js"

export type TrustedProxy = "cloudflare" | "none"

export interface PeerAddresses {
  readonly socket: string | undefined
  readonly onFly: boolean
}

export interface EdgeTrust {
  readonly proxy: TrustedProxy
  readonly edgeSecret: string | undefined
}

export const EDGE_SECRET_HEADER = "x-codevisor-edge"

export const withTrustedEdgeHeaders = (
  request: Request,
  trust: EdgeTrust,
  peer: PeerAddresses
): Request => {
  const connecting = connectingAddress(request, peer)
  const fromEdge = cameThroughEdge(request, trust, connecting)
  const headers = new Headers(request.headers)
  headers.delete(EDGE_SECRET_HEADER)
  headers.delete(EDGE_TRUSTED_HEADER)
  if (fromEdge) headers.set(EDGE_TRUSTED_HEADER, "1")
  if (!fromEdge) {
    for (const name of edgeHeaders) headers.delete(name)
    if (connecting !== undefined) headers.set("cf-connecting-ip", connecting)
  }
  return new Request(request, { headers })
}

export const isCloudflare = (address: string): boolean =>
  cloudflareRanges.check(address, isIPv6(address) ? "ipv6" : "ipv4")

const cameThroughEdge = (
  request: Request,
  trust: EdgeTrust,
  connecting: string | undefined
): boolean => {
  if (trust.proxy !== "cloudflare" || connecting === undefined || !isCloudflare(connecting)) {
    return false
  }
  return (
    trust.edgeSecret === undefined ||
    sameSecret(request.headers.get(EDGE_SECRET_HEADER), trust.edgeSecret)
  )
}

const sameSecret = (presented: string | null, expected: string): boolean => {
  const given = Buffer.from(presented ?? "")
  const wanted = Buffer.from(expected)
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

const connectingAddress = (request: Request, peer: PeerAddresses): string | undefined => {
  const forwarded = peer.onFly ? request.headers.get("fly-client-ip") : null
  return forwarded ?? normalized(peer.socket)
}

const normalized = (address: string | undefined): string | undefined =>
  address?.startsWith("::ffff:") ? address.slice("::ffff:".length) : address

const edgeHeaders = [
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ipcontinent",
  "cf-iplatitude",
  "cf-iplongitude",
  "true-client-ip"
]

const cloudflareIPv4 = [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22"
]

const cloudflareIPv6 = [
  "2400:cb00::/32",
  "2606:4700::/32",
  "2803:f800::/32",
  "2405:b500::/32",
  "2405:8100::/32",
  "2a06:98c0::/29",
  "2c0f:f248::/32"
]

const cloudflareRanges = (() => {
  const list = new BlockList()
  for (const range of cloudflareIPv4) addSubnet(list, range, "ipv4")
  for (const range of cloudflareIPv6) addSubnet(list, range, "ipv6")
  return list
})()

function addSubnet(list: BlockList, range: string, family: "ipv4" | "ipv6"): void {
  const [network, prefix] = range.split("/")
  list.addSubnet(network!, Number(prefix), family)
}

import type { AddressInfo } from "node:net"

export type Json = ReturnType<typeof JSON.parse>

export type JsonFields = Record<string, Json>

interface Listening {
  readonly address: () => AddressInfo | string | null
}

export const parsed = <Shape>(text: string, whenEmpty?: Shape): Shape => {
  if (text === "" && whenEmpty !== undefined) return whenEmpty
  return JSON.parse(text)
}

export const shaped = <Shape>(value: unknown, whenMissing?: Shape): Shape =>
  parsed(value === undefined ? "" : JSON.stringify(value), whenMissing)

export const override = <Service extends object>(
  service: Service,
  changes: Partial<Service>
): void => {
  Object.assign(service, changes)
}

export const portOf = (server: Listening): number => {
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("The server has no port")
  return address.port
}

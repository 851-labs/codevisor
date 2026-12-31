import type { HubToMachine, MachineToHub } from "@codevisor/api"

const LEASE_MS = 30_000

type Members = Extract<MachineToHub, { t: "role-members" }>

interface Standing {
  readonly version: number
  readonly holder?: string
}

export const openRoles = (say: (deviceId: string, frame: HubToMachine) => void) => {
  const members = new Map<string, Members>()
  const standings = new Map<string, Standing>()
  const standingOf = (role: string): Standing => standings.get(role) ?? { version: 0 }
  const hears =
    (role: string) =>
    ({ candidate, watch }: Members) =>
      candidate.includes(role) || watch.includes(role)

  const announce = (role: string): void => {
    for (const [deviceId, joined] of members) {
      if (!hears(role)(joined)) continue
      say(deviceId, { t: "role-holders", roles: [{ role, ...standingOf(role) }] })
    }
  }

  const elect = (role: string): void => {
    const holder = [...members].find(([, { candidate }]) => candidate.includes(role))?.[0]
    const { version } = standingOf(role)
    standings.set(role, { version: version + 1, ...(holder === undefined ? {} : { holder }) })
  }

  const isVacant = (role: string): boolean => standingOf(role).holder === undefined

  const join = (deviceId: string, joined: Members): void => {
    members.set(deviceId, joined)
    for (const role of joined.candidate.filter(isVacant)) elect(role)
    for (const role of [...joined.candidate, ...joined.watch]) announce(role)
  }

  const passOn = (role: string): void => {
    elect(role)
    announce(role)
  }

  const heldBy = (deviceId: string): Array<string> =>
    [...standings].filter(([, { holder }]) => holder === deviceId).map(([role]) => role)

  return {
    holder: (role: string) => standingOf(role).holder,
    hear: (deviceId: string, frame: MachineToHub): void => {
      if (frame.t === "role-members") join(deviceId, frame)
      if (frame.t === "role-release" && standingOf(frame.role).holder === deviceId)
        passOn(frame.role)
      if (frame.t !== "role-renew") return
      const { holder, version } = standingOf(frame.role)
      const held = holder === deviceId && version === frame.version
      say(deviceId, { ...frame, t: "role-lease", held, leaseMs: LEASE_MS })
    },
    gone: (deviceId: string): void => {
      members.delete(deviceId)
      for (const role of heldBy(deviceId)) passOn(role)
    }
  }
}

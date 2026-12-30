import { validId } from "./records.mjs"

const managers = new Map([
  ["app", "Codevisor app"],
  ["external", "External"]
])

const relays = new Map([
  ["connected", { label: "Connected", detail: "This machine is connected to the Cloud relay." }],
  ["connecting", { label: "Connecting", detail: "This machine is connecting to the Cloud relay." }],
  ["reconnecting", { label: "Reconnecting", detail: "Reconnecting to the Cloud relay." }],
  ["stopped", { label: "Stopped", detail: "The relay stopped. Check the local server." }],
  [
    "revoked",
    {
      label: "Access revoked",
      detail: "Cloud refused this machine’s registration. Check your account in Codevisor."
    }
  ],
  [
    "unsupported-protocol",
    {
      label: "Update required",
      detail: "Update the local Codevisor server to reconnect to Cloud."
    }
  ]
])

export async function accountPanel({ get, info, personal }) {
  const { id, machineId, version } = info ?? {}

  function sameServer(current) {
    return (
      current?.kind === "local" &&
      validId(id) &&
      current.id === id &&
      validId(machineId) &&
      current.machineId === machineId &&
      current.version === version
    )
  }

  async function readRegistration() {
    if (!sameServer(info)) return undefined
    const cloud = await get("cloud")
    if (!sameServer(info) || !validRegistration(cloud)) return undefined
    if (cloud.deviceId === info.cloudDeviceId) return cloud

    const latest = await get("info")
    if (!sameServer(info) || !sameServer(latest)) return undefined
    if (latest.cloudDeviceId === cloud.deviceId) return cloud
    return undefined
  }

  async function load() {
    try {
      const cloud = await readRegistration()
      if (!cloud) return unavailable(load)
      return account(connection(cloud), load, personal)
    } catch {
      return unavailable(load)
    }
  }

  return load()
}

function validRegistration(cloud) {
  if (cloud?.connected === true) return validId(cloud.deviceId)
  return (
    cloud?.connected === false &&
    cloud.deviceId === undefined &&
    cloud.state === undefined &&
    cloud.managedBy === undefined
  )
}

function connection(cloud) {
  if (!cloud.connected) {
    return {
      status: "Not linked",
      detail: "This machine isn’t linked to a Codevisor Cloud account.",
      rows: [
        { title: "On Mac", detail: "Open Settings › Account in Codevisor and sign in to Cloud." },
        { title: "From the command line", detail: "Run codevisor auth login on this machine." }
      ]
    }
  }

  const relay = relays.get(cloud.state) ?? {
    label: "Unknown",
    detail: "The local server couldn’t confirm the relay connection."
  }
  const manager = managers.get(cloud.managedBy)
  const rows = [
    { title: "Relay", value: relay.label },
    { title: "Managed by", value: manager ?? "Unknown" }
  ]
  return {
    status: cloud.state === "revoked" ? "Access revoked" : "Linked",
    detail: relay.detail,
    rows,
    note: "This link applies to the machine. Check your sign-in status in Codevisor on Mac or iOS."
  }
}

function account(link, reload, personal) {
  const back = () => account(link, reload, personal)
  const details = () => ({
    title: "Cloud Connection",
    groups: [
      {
        title: "This Machine",
        rows: link.rows,
        note: personal ? "Manage this machine’s Cloud link in Codevisor on this Mac." : link.note
      }
    ],
    back
  })
  return {
    title: "Account",
    groups: [
      {
        title: "Codevisor Cloud",
        rows: [
          {
            title: "This machine",
            symbol: "cloud",
            value: link.status,
            detail: link.detail,
            actions: [{ title: "Details", run: details }]
          }
        ]
      },
      personal
        ? {
            title: "Personal Account",
            rows: [
              {
                title: "Codevisor Cloud",
                detail: "Sign in, manage your account or check connected providers.",
                actions: [{ title: "Manage Account…", run: () => personal(back) }]
              }
            ],
            note: "Your personal sign-in is separate from this machine’s Cloud connection."
          }
        : accountOptions(back)
    ],
    actions: [{ title: "Refresh", run: reload }]
  }
}

function accountOptions(back) {
  const title = "Connected Accounts"
  const run = () => ({
    title,
    groups: [
      {
        title: "Sign-in Methods",
        rows: [
          {
            title: "View or add accounts",
            detail:
              "Sign in to Codevisor Cloud on Mac or iOS, then open Settings › Account › Connected Accounts."
          }
        ],
        note: "A connected account lets you sign in to the same Codevisor account with another provider."
      }
    ],
    back
  })
  return {
    title: "Cloud Account",
    rows: [
      {
        title,
        symbol: "person.crop.circle.fill",
        detail: "The local server can’t show your email or connected sign-in methods.",
        actions: [{ title: "Learn More", run }]
      }
    ],
    note: "To sign in, sign out or delete your Cloud account, open Settings › Account in Codevisor on Mac or iOS."
  }
}

function unavailable(retry) {
  return {
    title: "Account",
    groups: [],
    note: "Couldn’t verify this machine’s Codevisor Cloud link. Check the local server and try again.",
    actions: [{ title: "Try Again", run: retry }]
  }
}

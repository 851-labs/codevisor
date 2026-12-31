import { machineKeys } from "./machine-keys.mjs"

function printKey(value) {
  return value.match(/.{8}/g).join(" ")
}

export async function machineKeyPage({ machine, info, storage, cloud, verifyLocal, back }) {
  const keys = machineKeys({ info, storage, cloud })
  const title = "Machine Key"
  const name = machine.label

  function unavailable() {
    return {
      title,
      back,
      groups: [],
      note: "Couldn’t verify this machine. Check that this Mac and the other machine are linked to the same Codevisor account.",
      actions: [{ title: "Try Again", run: load }]
    }
  }

  function display(target) {
    const changed = target.saved !== target.fingerprint
    const rows = [{ title: name, value: changed ? "Key changed" : "Trusted" }]
    if (changed) rows.push({ title: "Previous fingerprint", detail: printKey(target.saved) })
    rows.push({ title: "SHA-256 fingerprint", detail: printKey(target.fingerprint) })
    const page = { title, back, groups: [{ title: "Identity", rows }] }
    if (!changed) return page
    page.note =
      "This machine’s identity has changed. Verify its new fingerprint before connecting again."
    page.actions = [
      {
        title: "Trust New Key",
        confirm:
          "Trust the new key for “" +
          name +
          "”? Confirm that you recognize this change before replacing the saved key on this Mac.",
        async change() {
          try {
            await verifyLocal()
            return display(await keys.accept(target, verifyLocal))
          } catch {
            return unavailable()
          }
        }
      }
    ]
    return page
  }

  async function load() {
    try {
      await verifyLocal()
      let target = await keys.inspect(machine.id)
      if (
        !name ||
        machine.isCurrent ||
        target.name !== machine.name ||
        target.online !== machine.online
      )
        return unavailable()
      await verifyLocal()
      if (target.saved === undefined) target = await keys.accept(target, verifyLocal)
      return display(target)
    } catch {
      return unavailable()
    }
  }
  return load()
}

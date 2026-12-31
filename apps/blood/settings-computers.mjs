import { validId } from "./records.mjs"

function verify(ok) {
  if (!ok) throw new Error("The computer changed. Reopen Settings.")
}

function canonical(name) {
  verify(
    typeof name === "string" &&
      name.isWellFormed() &&
      name.trim() === name &&
      name &&
      name.length <= 256 &&
      !/[\p{Cc}\p{Cf}]/u.test(name)
  )
  return name.normalize("NFKC").toLowerCase()
}

export function settingsComputers(local, connect, section, confirmed) {
  const { id, machineId, kind } = local.info ?? {}
  verify(kind === "local" && validId(id) && validId(machineId))
  const host = { id, machineId, name: "This Mac", local: true }
  const peers = connect()
  const computers = [host]
  const ids = new Set([id.toLowerCase()])
  const machines = new Set([machineId.toLowerCase()])
  const names = new Map([[canonical(host.name), 1]])
  for (const peer of peers) {
    if (!peer[section]) continue
    const name = peer.name()
    const key = canonical(name)
    verify(
      validId(peer.id) &&
        validId(peer.machineId) &&
        !ids.has(peer.id.toLowerCase()) &&
        !machines.has(peer.machineId.toLowerCase())
    )
    ids.add(peer.id.toLowerCase())
    machines.add(peer.machineId.toLowerCase())
    names.set(key, (names.get(key) ?? 0) + 1)
    computers.push({
      id: peer.id,
      machineId: peer.machineId,
      kind: peer.kind,
      name,
      peer,
      api: peer[section]
    })
  }
  const labels = new Set(names.keys())
  for (const computer of computers) {
    const { peer, name } = computer
    const same = names.get(canonical(name)) > 1
    computer.label = name
    if (!computer.local && same) {
      let number = computers.indexOf(computer) + 1
      const stem = name.slice(0, 225).toWellFormed()
      do {
        computer.label = stem + " (computer " + number + ")"
        number++
      } while (labels.has(canonical(computer.label)))
      labels.add(canonical(computer.label))
    }
    computer.current = () => {
      verify(local.info.id === id && local.info.machineId === machineId && local.info.kind === kind)
      if (!peer) return
      const live = connect().filter((target) => target[section])
      verify(
        live.length === computers.length - 1 &&
          live.every(
            (target, i) =>
              target === computers[i + 1].peer && target.name() === computers[i + 1].name
          )
      )
      verify(
        peer.id === computer.id &&
          peer.machineId === computer.machineId &&
          peer.kind === computer.kind &&
          peer[section] === computer.api
      )
    }
    computer.access = async () => {
      computer.current()
      if (!peer) return local
      const api = computer.api
      const checkInfo = async () => {
        computer.current()
        const info = await api.get("info")
        computer.current()
        verify(
          info.id === computer.id &&
            info.machineId === computer.machineId &&
            info.kind === computer.kind &&
            ["local", "remote"].includes(info.kind)
        )
        return info
      }
      const info = await checkInfo()
      async function get(path) {
        computer.current()
        if (section === "projects" && path.endsWith("/git/branches")) verify(confirmed())
        const result = await api.get(path)
        computer.current()
        if (path === "info")
          verify(
            result.id === info.id &&
              result.machineId === info.machineId &&
              result.kind === info.kind &&
              result.version === info.version
          )
        return result
      }
      async function write(method, path, body, status) {
        verify(confirmed())
        const current = await checkInfo()
        verify(current.version === info.version && confirmed())
        const receipt = await api.write(method, path, body, status)
        computer.current()
        return receipt
      }
      return {
        info,
        get,
        write,
        refresh: local.refresh,
        connectedComputer: true,
        authAvailable: false
      }
    }
  }
  return computers
}

export function computerPage(computer, page, home) {
  const { label, local } = computer
  function wrap(action) {
    if (!action) return undefined
    return async (...args) => {
      computer.current()
      const next = await action(...args)
      if (!next) return next
      computer.current()
      return computerPage(computer, next, home)
    }
  }
  function button(control) {
    const copy = { ...control }
    if (control.run) copy.run = wrap(control.run)
    if (control.change) copy.change = wrap(control.change)
    if (control.change || control.confirm) {
      const question =
        control.confirm ||
        "Allow Codevisor to " +
          control.title.toLowerCase() +
          "? This can contact harness providers."
      copy.confirm = question.includes("on this machine")
        ? question.replaceAll("on this machine", () => "on " + label)
        : "Selected computer — " + label + ". " + question
    }
    return copy
  }
  if (page.authPending || page.handoff || page.browser) {
    verify(local)
    return page
  }
  const groups = page.groups?.map((group) => ({
    ...group,
    title: group.title === "This machine" ? label : group.title,
    rows: group.rows?.map((row) => ({ ...row, actions: row.actions?.map(button) }))
  }))
  const first = groups?.[0]
  const named =
    first?.title === label ||
    (first?.title === "Machines" && first.rows?.length === 1 && first.rows[0].title === label)
  const note = named ? page.note : [label, page.note].filter(Boolean).join(" · ")
  return {
    ...page,
    groups,
    note,
    actions: page.actions?.map(button),
    ...(page.observe && { observe: wrap(page.observe) }),
    back: wrap(page.back) ?? home
  }
}

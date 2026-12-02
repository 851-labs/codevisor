import type { DnsRecord, Fault, Infra } from "./model.js"

export const isFlyRecord = (infra: Infra, record: DnsRecord): boolean =>
  record.type === "CNAME" && record.content === infra.target.flyOrigin && record.proxied

export const moveHostToFly = async (
  infra: Infra,
  confirmLive: () => Promise<void>
): Promise<void> => {
  const domain = await infra.edge.customDomainId()
  const restore = () => restoreCustomDomain(infra)
  const release = infra.whileInterruptible(restore)
  try {
    if (domain !== undefined) await infra.edge.detachCustomDomain(domain)
    injected(infra, "after-detach")
    await createOriginRecordPromptly(infra)
    injected(infra, "after-origin-record")
    await confirmLive()
  } catch (cause) {
    await restore()
    throw new Error(
      `Moving ${infra.target.host} to Fly failed, so its custom domain is back on the Worker. The realtime version stays deployed and forwards cloud paths to Fly; run rollback to return to the combined Worker.`,
      { cause }
    )
  } finally {
    release()
  }
}

export const restoreCustomDomain = async (infra: Infra): Promise<void> => {
  let failure: unknown
  for (let attempt = 1; attempt <= restoreAttempts; attempt += 1) {
    try {
      await attach(infra, attempt)
      if ((await infra.edge.customDomainId()) !== undefined) {
        await deleteFlyRecords(infra)
        infra.log(`custom domain: ${infra.target.host} is attached to ${infra.target.script}`)
        return
      }
    } catch (cause) {
      failure = cause
      infra.log(`custom domain: reattach attempt ${attempt} failed: ${messageOf(cause)}`)
    }
    await infra.sleep(restoreRetryMs)
  }
  throw new Error(
    `COULD NOT REATTACH ${infra.target.host}. Reattach it by hand now: PUT /accounts/<account>/workers/domains {"hostname":"${infra.target.host}","service":"${infra.target.script}","environment":"production","zone_id":"<zone>"}`,
    { cause: failure }
  )
}

const attach = async (infra: Infra, attempt: number): Promise<void> => {
  if (attempt === 1) return infra.edge.attachCustomDomain()
  const flyRecords = (await infra.edge.hostRecords()).filter((record) => isFlyRecord(infra, record))
  if (flyRecords.length === 0) return infra.edge.attachCustomDomain()
  for (const record of flyRecords) await infra.edge.deleteRecord(record.id)
  try {
    await infra.edge.attachCustomDomain()
  } catch (cause) {
    await infra.edge.createOriginRecord()
    throw cause
  }
}

const createOriginRecordPromptly = async (infra: Infra): Promise<void> => {
  const started = infra.now()
  for (;;) {
    const failure = await infra.edge.createOriginRecord().then(
      () => undefined,
      (cause: unknown) => cause
    )
    const records = await infra.edge.hostRecords()
    if (records.some((record) => isFlyRecord(infra, record))) {
      infra.log(`dns: ${infra.target.host} → ${infra.target.flyOrigin} (proxied)`)
      return
    }
    const elapsed = infra.now() - started
    if (elapsed >= originRecordDeadlineMs) throw failure ?? new Error("the CNAME didn't appear")
    if (elapsed >= leftoverGraceMs) {
      for (const record of records) await infra.edge.deleteRecord(record.id)
    }
    await infra.sleep(originRecordRetryMs)
  }
}

const deleteFlyRecords = async (infra: Infra): Promise<void> => {
  for (const record of await infra.edge.hostRecords()) {
    if (isFlyRecord(infra, record)) await infra.edge.deleteRecord(record.id)
  }
}

const injected = (infra: Infra, fault: Fault): void => {
  if (infra.fault === fault) throw new Error(`injected failure ${fault}`)
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

const restoreAttempts = 5
const restoreRetryMs = 1_000
const originRecordRetryMs = 250
const leftoverGraceMs = 2_000
const originRecordDeadlineMs = 10_000

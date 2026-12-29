import { lockUser, type CloudDatabase, type CloudQueries } from "@codevisor/cloud-db"
import { cloudChat, runnerWorkspace, sandboxRecord } from "@codevisor/cloud-db/schema"
import { and, eq, inArray, isNull, sql } from "drizzle-orm"
import { Schema } from "effect"

import { SandboxFailure } from "./errors.js"
import { parseStoredSandbox, type StoredSandbox } from "./records.js"
import { pinnedRunnerHarness, runnerHarness } from "./runner-setup.js"
import type { SecretBox } from "./secret-box.js"

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      projectId: Schema.String,
      remoteProjectId: Schema.String,
      harnessId: Schema.optionalKey(Schema.Literals(runnerHarness.options)),
      accountId: Schema.String,
      projectName: Schema.String,
      repoUrl: Schema.optionalKey(Schema.String),
      createdAt: Schema.String,
      chatKey: Schema.String,
      branch: Schema.optionalKey(Schema.String)
    })
  )
)

const address = (userId: string, name: string) => ({ userId, kind: "runner-workspace", name })
const owned = (userId: string, id: string) =>
  and(eq(runnerWorkspace.userId, userId), eq(runnerWorkspace.id, id))
const conflict = () =>
  new SandboxFailure(409, "This workspace is already attached to another sandbox")

const assignChats = async (
  db: CloudQueries,
  userId: string,
  workspaceId: string,
  devices: string[]
) => {
  if (!devices.length) return
  await db
    .update(cloudChat)
    .set({ workspaceId })
    .where(
      and(
        eq(cloudChat.userId, userId),
        inArray(cloudChat.deviceId, devices),
        isNull(cloudChat.workspaceId)
      )
    )
}

export const runnerWorkspaces = (db: CloudDatabase, box: SecretBox) => {
  const get = async (userId: string, id: string, sandboxId: string) => {
    const [row] = await db.select().from(runnerWorkspace).where(owned(userId, id))
    if (!row) return undefined
    if (row.sandboxId !== sandboxId) throw conflict()
    const value = await box.open(address(userId, id), row)
    const source = decode(new TextDecoder().decode(value))
    return { ...source, harnessId: source.harnessId ?? "codex" }
  }

  const attach = async (userId: string, sandbox: StoredSandbox, chatKey: string) => {
    const { runner, workspaceId, deviceId } = sandbox
    if (!runner || !workspaceId) throw new SandboxFailure(409, "Missing runner workspace")
    const existing = await get(userId, workspaceId, sandbox.id)
    if (existing) return existing
    const source = {
      projectId: sandbox.projectId,
      remoteProjectId: runner.projectId,
      projectName: sandbox.projectName || sandbox.name,
      harnessId: pinnedRunnerHarness(sandbox),
      accountId: runner.accountId,
      createdAt: sandbox.createdAt,
      ...(sandbox.repoUrl ? { repoUrl: sandbox.repoUrl } : {}),
      chatKey
    }
    const sealed = await box.seal(
      address(userId, workspaceId),
      new TextEncoder().encode(JSON.stringify(source))
    )
    await db.transaction(async (tx) => {
      const [placed] = await tx
        .insert(runnerWorkspace)
        .values({ userId, id: workspaceId, sandboxId: sandbox.id, ...sealed })
        .onConflictDoNothing()
        .returning({ id: runnerWorkspace.id })
      if (!placed) return
      const devices = [...(sandbox.previousDeviceIds ?? [])]
      if (deviceId) devices.push(deviceId)
      await assignChats(tx, userId, workspaceId, devices)
    })
    const placed = await get(userId, workspaceId, sandbox.id)
    if (!placed) throw conflict()
    return placed
  }

  const rememberBranch = async (userId: string, sandbox: StoredSandbox, branch: string) => {
    const { workspaceId, deviceId, id } = sandbox
    if (!workspaceId || !deviceId || !sandbox.runner || !sandbox.repoUrl) throw conflict()
    const source = await get(userId, workspaceId, id)
    if (!source) throw conflict()
    if (source.branch === branch) return
    const sealed = await box.seal(
      address(userId, workspaceId),
      new TextEncoder().encode(JSON.stringify({ ...source, branch }))
    )
    const current = db
      .select({ id: sandboxRecord.id })
      .from(sandboxRecord)
      .where(
        and(
          eq(sandboxRecord.userId, userId),
          eq(sandboxRecord.id, id),
          sql`${sandboxRecord.record}::jsonb @> ${JSON.stringify({ deviceId, workspaceId, state: "ready" })}::jsonb`
        )
      )
    const [updated] = await db
      .update(runnerWorkspace)
      .set(sealed)
      .where(and(owned(userId, workspaceId), eq(runnerWorkspace.sandboxId, current)))
      .returning({ id: runnerWorkspace.id })
    if (!updated) throw conflict()
  }

  const beginReplacement = (userId: string, next: StoredSandbox, now: number) =>
    db.transaction(async (tx) => {
      await lockUser(tx, userId)
      const [current] = await tx
        .select()
        .from(sandboxRecord)
        .where(and(eq(sandboxRecord.userId, userId), eq(sandboxRecord.id, next.id)))
        .for("update")
      if (!current) throw conflict()
      const previous = parseStoredSandbox(current.record)
      if (
        previous.setupOwner ||
        previous.deviceId !== next.deviceId ||
        previous.workspaceId !== next.workspaceId ||
        !["ready", "failed"].includes(previous.state)
      )
        throw conflict()
      await tx
        .update(sandboxRecord)
        .set({ record: JSON.stringify(next), updatedAt: now })
        .where(and(eq(sandboxRecord.userId, userId), eq(sandboxRecord.id, next.id)))
    })
  const beginRestore = (userId: string, next: StoredSandbox, now: number) =>
    db.transaction(async (tx) => {
      await lockUser(tx, userId)
      if (!next.workspaceId || !next.restoreFrom) throw conflict()
      const [source] = await tx
        .select({ id: runnerWorkspace.id })
        .from(runnerWorkspace)
        .where(
          and(owned(userId, next.workspaceId), eq(runnerWorkspace.sandboxId, next.restoreFrom))
        )
        .for("update")
      if (!source) throw conflict()
      const record = sql`${sandboxRecord.record}::jsonb`
      const [busy] = await tx
        .select({ id: sandboxRecord.id })
        .from(sandboxRecord)
        .where(
          and(
            eq(sandboxRecord.userId, userId),
            sql`${record}->>'restoreFrom' = ${next.restoreFrom} and ${record} ? 'setupOwner'`
          )
        )
        .limit(1)
      if (busy) throw new SandboxFailure(409, "This workspace is already being restored")
      const row = { record: JSON.stringify(next), updatedAt: now }
      const [created] = await tx
        .insert(sandboxRecord)
        .values({ userId, id: next.id, ...row })
        .onConflictDoUpdate({
          target: [sandboxRecord.userId, sandboxRecord.id],
          set: row,
          setWhere: sql`${record}->>'state' = 'failed' and ${record}->>'restoreFrom' = ${next.restoreFrom}`
        })
        .returning({ id: sandboxRecord.id })
      if (!created) throw conflict()
    })

  const guardArchive = async (userId: string, sandboxId: string, deviceId?: string) => {
    const [workspace] = await db
      .select({ id: runnerWorkspace.id })
      .from(runnerWorkspace)
      .where(and(eq(runnerWorkspace.userId, userId), eq(runnerWorkspace.sandboxId, sandboxId)))
    if (!workspace) return
    if (deviceId) {
      const [target] = await db
        .select({ id: sandboxRecord.id })
        .from(sandboxRecord)
        .where(
          and(
            eq(sandboxRecord.userId, userId),
            sql`${sandboxRecord.record}::jsonb @> ${JSON.stringify({
              deviceId,
              workspaceId: workspace.id,
              restoreFrom: sandboxId,
              setupAction: "restoring"
            })}::jsonb`,
            sql`${sandboxRecord.record}::jsonb ? 'runner' and ${sandboxRecord.record}::jsonb ? 'setupOwner'`,
            sql`not (${sandboxRecord.record}::jsonb @> '{"cancelled":true}'::jsonb)`
          )
        )
      if (target) return
    }
    throw new SandboxFailure(409, "This checkpoint belongs to a Cloud workspace")
  }
  const attachChats = (userId: string, workspaceId: string, deviceId: string) =>
    assignChats(db, userId, workspaceId, [deviceId])

  return { get, attach, attachChats, rememberBranch, beginReplacement, beginRestore, guardArchive }
}

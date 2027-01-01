import { execFile } from "node:child_process"
import { access, constants, readFile, readdir, readlink, statfs } from "node:fs/promises"
import { basename, dirname, join, sep } from "node:path"
import { promisify } from "node:util"

import type { StoragePlace } from "./storage-place.js"

export interface StorageDisk {
  readonly id: string
  readonly name: string
  readonly kind: "internal" | "external" | "network"
  readonly folder: string
  readonly freeBytes?: number | undefined
}

export interface MountedDisk {
  readonly path: string
  readonly type: string
  readonly options: ReadonlyArray<string>
}

export interface DiskHost {
  readonly platform: NodeJS.Platform
  readonly mounts: () => Promise<ReadonlyArray<MountedDisk>>
  readonly isWritable: (path: string) => Promise<boolean>
  readonly freeBytes: (path: string) => Promise<number | undefined>
  readonly startupDiskName: () => Promise<string>
}

export const homeDiskId = "home"

export const listStorageDisks = async (
  root: string,
  host: DiskHost = systemDiskHost
): Promise<ReadonlyArray<StorageDisk>> => {
  const mounts = await host.mounts().catch(() => [])
  const usable = mounts.filter((mount) => canHoldWorkspaces(mount, host.platform))
  const writable = await Promise.all(usable.map((mount) => host.isWritable(mount.path)))
  const others = usable.filter((mount, index) => writable[index] === true && !holds(mount, root))
  return Promise.all([
    homeDisk(root, mounts, host),
    ...others.map((mount) => addedDisk(mount, host))
  ])
}

export const diskHolding = (
  { folder, linked }: StoragePlace,
  disks: ReadonlyArray<StorageDisk>
): StorageDisk => {
  const known = disks.find((disk) => (linked ? disk.folder === folder : disk.id === homeDiskId))
  if (known !== undefined) return known

  const mount = basename(folder) === storageFolderName ? dirname(folder) : folder
  return { id: mount, name: basename(mount), kind: "external", folder }
}

export const isOnNetworkDisk = async (
  path: string,
  host: DiskHost = systemDiskHost
): Promise<boolean> => networkMountHolding(path, await host.mounts().catch(() => [])) !== undefined

const networkMountHolding = (
  path: string,
  mounts: ReadonlyArray<MountedDisk>
): MountedDisk | undefined => {
  const [nearest] = mounts
    .filter((mount) => mount.path === "/" || holds(mount, path))
    .toSorted((left, right) => right.path.length - left.path.length)
  return nearest !== undefined && isNetworkType(nearest.type) ? nearest : undefined
}

const storageFolderName = "codevisor"

const homeDisk = async (
  root: string,
  mounts: ReadonlyArray<MountedDisk>,
  host: DiskHost
): Promise<StorageDisk> => {
  const home = { id: homeDiskId, folder: root, freeBytes: await host.freeBytes(dirname(root)) }
  const network = networkMountHolding(root, mounts)
  if (network !== undefined) return { ...home, name: basename(network.path), kind: "network" }

  return { ...home, name: await host.startupDiskName(), kind: "internal" }
}

const addedDisk = async (mount: MountedDisk, host: DiskHost): Promise<StorageDisk> => ({
  id: mount.path,
  name: basename(mount.path),
  kind: isNetworkType(mount.type) ? "network" : "external",
  folder: join(mount.path, storageFolderName),
  freeBytes: await host.freeBytes(mount.path)
})

const macTypes = new Set(["apfs", "hfs"])
const linuxTypes = new Set(["btrfs", "ceph", "ext4", "fuse", "nfs", "nfs4", "xfs", "zfs"])
const hiddenLinuxRoots = ["/boot", "/dev", "/etc", "/proc", "/run", "/snap", "/sys", "/usr", "/var"]
const refusedOptions = new Set(["nobrowse", "noexec", "read-only", "ro"])

const canHoldWorkspaces = (mount: MountedDisk, platform: NodeJS.Platform): boolean => {
  if (mount.options.some((option) => refusedOptions.has(option))) return false
  if (platform === "darwin") return macTypes.has(mount.type) && mount.path.startsWith("/Volumes/")
  if (platform !== "linux" || mount.path === "/") return false

  const type = mount.type.split(".")[0] ?? mount.type
  return linuxTypes.has(type) && !hiddenLinuxRoots.some((root) => isInside(mount.path, root))
}

const isNetworkType = (type: string): boolean => /^(ceph|fuse|nfs)/.test(type)

const holds = (mount: MountedDisk, root: string): boolean => isInside(root, mount.path)

const isInside = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(`${folder}/`) || path.startsWith(folder + sep)

export const parseMacMounts = (output: string): ReadonlyArray<MountedDisk> =>
  output.split("\n").flatMap((line) => {
    const match = /^.+? on (\/.*) \(([^()]+)\)$/.exec(line)
    if (match === null) return []
    const [type = "", ...options] = match[2]!.split(", ")
    return [{ path: match[1]!, type, options }]
  })

export const parseLinuxMounts = (output: string): ReadonlyArray<MountedDisk> =>
  output.split("\n").flatMap((line) => {
    const [, path, type, options] = line.split(" ")
    if (path === undefined || type === undefined || options === undefined) return []
    return [{ path: unescapeMountPath(path), type, options: options.split(",") }]
  })

const unescapeMountPath = (path: string): string =>
  path.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(Number.parseInt(code, 8)))

const readMounts = async (): Promise<ReadonlyArray<MountedDisk>> => {
  if (process.platform === "darwin") {
    const { stdout } = await promisify(execFile)("/sbin/mount", [])
    return parseMacMounts(stdout)
  }
  if (process.platform === "linux") {
    return parseLinuxMounts(await readFile("/proc/self/mounts", "utf8"))
  }
  return []
}

const freeBytes = async (path: string): Promise<number | undefined> => {
  const stats = await statfs(path).catch(() => undefined)
  return stats === undefined ? undefined : stats.bavail * stats.bsize
}

const macStartupDiskName = async (): Promise<string> => {
  for (const name of await readdir("/Volumes").catch(() => [])) {
    const target = await readlink(join("/Volumes", name)).catch(() => undefined)
    if (target === "/") return name
  }
  return "Startup Disk"
}

export const systemDiskHost: DiskHost = {
  platform: process.platform,
  mounts: readMounts,
  isWritable: (path) =>
    access(path, constants.W_OK).then(
      () => true,
      () => false
    ),
  freeBytes,
  startupDiskName: async () => {
    if (process.platform === "darwin") return macStartupDiskName()
    return "Machine Disk"
  }
}

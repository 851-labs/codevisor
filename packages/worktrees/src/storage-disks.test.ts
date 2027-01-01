import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import {
  diskHolding,
  listStorageDisks,
  parseLinuxMounts,
  parseMacMounts,
  type DiskHost,
  type MountedDisk
} from "./storage-disks.js"

const hostWith = (
  platform: NodeJS.Platform,
  mounts: ReadonlyArray<MountedDisk>,
  readOnly: ReadonlyArray<string> = []
): DiskHost => ({
  platform,
  mounts: () => Promise.resolve(mounts),
  isWritable: (path) => Promise.resolve(!readOnly.includes(path)),
  freeBytes: () => Promise.resolve(1_000),
  startupDiskName: () => Promise.resolve("Startup")
})

const macMounts = parseMacMounts(
  [
    "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
    "/dev/disk3s3 on /Volumes/Recovery (apfs, local, journaled, nobrowse)",
    "/dev/disk5s1 on /Volumes/Samsung T7 (2) (apfs, local, nodev, nosuid, journaled, noowners)",
    "/dev/disk6s1 on /Volumes/CAMERA (exfat, local, nodev, nosuid, noowners)",
    "/dev/disk7s1 on /Volumes/Installer (hfs, local, nodev, nosuid, read-only)",
    "/dev/disk8s1 on /Volumes/Locked (apfs, local)"
  ].join("\n")
)

const linuxMounts = parseLinuxMounts(
  [
    "overlay / overlay rw,relatime 0 0",
    "proc /proc proc rw,nosuid 0 0",
    "/dev/sda1 /etc/hosts ext4 rw,relatime 0 0",
    "mfs#host:9421 /workspace fuse.mfs rw,relatime 0 0",
    "/dev/sdb1 /mnt/big\\040disk ext4 rw,relatime 0 0",
    "/dev/sdc1 /mnt/archive ext4 ro,relatime 0 0"
  ].join("\n")
)

describe("listStorageDisks", () => {
  it("offers the startup disk and writable Mac disks that keep permissions and links", async () => {
    const disks = await listStorageDisks(
      "/Users/me/codevisor",
      hostWith("darwin", macMounts, ["/Volumes/Locked"])
    )

    expect(disks).toEqual([
      {
        id: "home",
        name: "Startup",
        kind: "internal",
        folder: "/Users/me/codevisor",
        freeBytes: 1_000
      },
      {
        id: "/Volumes/Samsung T7 (2)",
        name: "Samsung T7 (2)",
        kind: "external",
        folder: join("/Volumes/Samsung T7 (2)", "codevisor"),
        freeBytes: 1_000
      }
    ])
  })

  it("offers mounted Linux volumes and leaves out system and read-only mounts", async () => {
    const disks = await listStorageDisks("/root/codevisor", hostWith("linux", linuxMounts))

    expect(disks.map(({ id, kind }) => [id, kind])).toEqual([
      ["home", "internal"],
      ["/workspace", "network"],
      ["/mnt/big disk", "external"]
    ])
  })

  it("doesn't list the disk the files already start on twice", async () => {
    const disks = await listStorageDisks("/workspace/codevisor", hostWith("linux", linuxMounts))

    expect(disks.map(({ id, name, kind }) => [id, name, kind])).toEqual([
      ["home", "workspace", "network"],
      ["/mnt/big disk", "big disk", "external"]
    ])
  })

  it("finds the startup disk of the machine it runs on", async () => {
    const root = join(tmpdir(), "codevisor-storage-root")

    const [home] = await listStorageDisks(root)

    expect(home).toMatchObject({ id: "home", kind: "internal", folder: root })
    expect(home?.name).not.toBe("")
    expect(home?.freeBytes).toBeGreaterThan(0)
  })
})

describe("diskHolding", () => {
  it("names a disk that is no longer connected", async () => {
    const disks = await listStorageDisks("/Users/me/codevisor", hostWith("darwin", macMounts))
    const folder = "/Volumes/Backup Drive/codevisor"

    expect(diskHolding({ folder, linked: true, connected: false }, disks)).toEqual({
      id: "/Volumes/Backup Drive",
      name: "Backup Drive",
      kind: "external",
      folder
    })
  })
})

import { join } from "node:path"

import { ensureStoreEntry, pruneStore, touchStoreEntry } from "./apfs-clone.ts"
import { withArtifactLock } from "./artifact-lock.ts"
import { bloodArtifactsRoot } from "./blood-artifact.ts"
import { pathExists } from "./files.ts"

export interface NativeLibrary {
  readonly name: string
  readonly key: string
  readonly build: (folder: string) => Promise<unknown>
  readonly environment?: Readonly<Record<string, string | undefined>>
}

export async function sharedNativeLibrary({
  name,
  key,
  build,
  environment = process.env
}: NativeLibrary): Promise<string> {
  const store = join(bloodArtifactsRoot(environment), "libraries", name)
  if (!(await pathExists(join(store, key)))) await buildOnce(store, key, build)

  await touchStoreEntry(store, key)
  await pruneStore(store, Date.now(), new Set([key]))
  return join(store, key)
}

const buildOnce = (store: string, key: string, build: NativeLibrary["build"]): Promise<string> =>
  withArtifactLock(join(store, `.${key}.lock`), () => ensureStoreEntry(store, key, build))

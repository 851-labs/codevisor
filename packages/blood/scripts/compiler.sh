# Sourced with $root set: sets $blood to the compiler that scripts/blood.lock.json pins for the client, and says where it
# keeps its cache. All worktrees share both. Each worktree has a store of its own in the cache, and the compiled objects
# are common to all, so a second worktree builds what the first one has built already in seconds.
artifacts=${CODEVISOR_BLOOD_ARTIFACTS_ROOT:-$HOME/.codevisor-development/artifacts/blood}
version=$(sed -n 's/^ *"client": "\(.*\)",*$/\1/p' "$root/scripts/blood.lock.json" | head -1)
case "$(uname -s)" in Darwin) platform=darwin ;; Linux) platform=linux ;; *) platform=win32 ;; esac
case "$(uname -m)" in arm64 | aarch64) platform=$platform-arm64 ;; *) platform=$platform-x64 ;; esac
blood=${BLOOD_BIN:-$artifacts/toolchains/$version-$platform/blood}
if [ "$platform" = win32-x64 ] || [ "$platform" = win32-arm64 ]; then
    blood=$(cd "$root" && node --input-type=module -e \
        'import { ensureBlood } from "./packages/devtools/src/blood-artifact.ts"; console.log((await ensureBlood("client")).tool)')
    blood=$(cygpath -u "$blood")
    # Blood unpacks archives with the tar of Windows. The one of Git, which comes first here, can't read .zip files.
    mkdir -p "$artifacts/windows-tar"
    cp -u "$(cygpath -u "$SYSTEMROOT")/System32/tar.exe" "$artifacts/windows-tar/" 2>/dev/null || true
    PATH=$(cygpath -u "$artifacts/windows-tar"):$PATH
elif [ ! -x "$blood" ]; then
    (cd "$root" && node --input-type=module -e \
        'import { ensureBlood } from "./packages/devtools/src/blood-artifact.ts"; await ensureBlood("client")')
fi
# Linux builds are for an old Linux and not for this one, see linux/system.mjs.
case "$platform:${BLOOD_CC:-}" in
linux-*:)
    BLOOD_CC=$(node "$root/packages/blood/scripts/linux/system.mjs") || exit 1
    export BLOOD_CC BLOOD_NO_RELR=1 BLOOD_CPU="${BLOOD_CPU:-generic}"
    ;;
esac
# One that nobody touched for days is taken away.
touch "$artifacts/toolchains/$version-$platform" 2>/dev/null || true
export BLOOD_TOOLCHAIN=local
# Many agents build on one Mac, and it has to stay usable. What runs side by side shares these.
export BLOOD_JOBS="${BLOOD_JOBS:-4}"
# Runs a command when it is its turn in the repository's queue for the cores of this Mac, which then sets BLOOD_JOBS.
# With --short first it is one that somebody waits for: a check, or the tests of a few packages.
queue() { node "$root/scripts/heavy.mjs" "$@"; }
half_the_jobs() { echo $(((BLOOD_JOBS + 1) / 2)); }
export BLOOD_CACHE_DIR="${BLOOD_CACHE_DIR:-$artifacts/cache}"
# In GB. Above it Blood deletes what was used longest ago, but nothing that a compile uses, and no fetched packages. Its own
# `cache prune` command has no such care and breaks the compiles of other worktrees.
export BLOOD_CACHE_MAX_GB="${BLOOD_CACHE_MAX_GB:-8}"

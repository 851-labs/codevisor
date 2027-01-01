# Native screen channel

`./b client` and `./b drive start` build the Rust bridge against Codevisor Net and Codevisor Media. The build reuses the same library across worktrees until sources, lockfiles, architecture or build profile change. It places the library beside the executable in `build/`. That is the only directory the loader searches. The first build needs Cargo, CMake and a platform compiler. Linux also needs pkg-config. The build fetches pinned ALSA development files and links Opus statically.

`./b package` builds the release library. Look in `build/packages/` for the Linux packages, the ad hoc signed macOS app and ZIP, or the Windows portable folder and ZIP. Keep the executable and library together. macOS distribution signing and notarization are separate from this local package.

Run `packages/blood/screen_media/channel/build.sh test` for the two-endpoint loopback test. It checks endpoint identity, the control hello and verdict, all eight stream identifiers, audio subscription, and the simulator channel limit. Run `REQUIRE_HEVC=1 ./b test packages/blood/screen_media apps/client/mac_viewer --all` for the Blood tests. Running the Rust tests directly on Linux requires ALSA development headers. Linux decoding requires GStreamer with the app, video conversion and libav plugins.

One Blood worker owns one bridge handle. The endpoint and runtime live until close. Codevisor Net handles QUIC and Codevisor Media handles media datagrams. Server requests go through the client machine transport. The app signing key currently lasts for the process. A simulator passes its UDID to `client.mac_viewer.live.run_simulator`. Channel 8 carries at most 4096 bytes per message in each direction.

# Native screen channel

From the repository root, run `packages/blood/screen_media/channel/build.sh` before `./b client`. It builds the Rust bridge against the repository's Codevisor Net and media crates and installs the dynamic library beside the client in `build`. Package the library beside the executable on each operating system. The client looks only in that directory. A missing library reports unsupported viewing.

Run `packages/blood/screen_media/channel/build.sh test` for the two-endpoint loopback test. It checks endpoint identity, the control hello and verdict, all eight stream identifiers, audio subscription, and the simulator channel limit. Run `REQUIRE_HEVC=1 ./b test packages/blood/screen_media apps/client/mac_viewer --all` for the Blood tests. Linux builds require the ALSA development headers, CMake and pkg-config. Linux decoding requires GStreamer with the app, video conversion and libav plugins.

One Blood worker owns one bridge handle. The endpoint and runtime live until close. Codevisor Net handles QUIC and Codevisor Media handles media datagrams. Server requests go through the client machine transport. The app signing key currently lasts for the process. A simulator passes its UDID to `client.mac_viewer.live.run_simulator`. Channel 8 carries at most 4096 bytes per message in each direction.

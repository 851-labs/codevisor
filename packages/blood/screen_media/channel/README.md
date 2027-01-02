# Native screen channel

`./b client` and `./b drive start` build the Rust bridge against Codevisor Net and Codevisor Media. The build reuses the same library across worktrees until sources, lockfiles, architecture or build profile change. It places the library beside the executable in `build/`. That is the only directory the loader searches. The first build needs Cargo, CMake and a platform compiler. Linux also needs pkg-config. The build fetches pinned ALSA development files and links Opus statically.

`./b package` builds the release library. Look in `build/packages/` for the Linux packages, the ad hoc signed macOS app and ZIP, or the Windows portable folder and ZIP. Keep the executable and library together. macOS distribution signing and notarization are separate from this local package.

Run `packages/blood/screen_media/channel/build.sh test` for the two-endpoint loopback test. It checks endpoint identity, the control hello and verdict, all eight stream identifiers, audio subscription, and the simulator channel limit. Run `REQUIRE_HEVC=1 ./b test packages/blood/screen_media apps/client/mac_viewer --all` for the Blood tests. Running the Rust tests directly on Linux requires ALSA development headers. Linux decoding requires GStreamer with the app, video conversion and libav plugins.

One Blood worker owns one bridge handle. Codevisor Net handles QUIC and Codevisor Media handles media datagrams. Server requests go through the client machine transport.

The whole app has one endpoint (`src/network.rs`), for what it looks at and what it shares, because a relay knows an endpoint by its key. The cloud worker gives the library the key and the relays of this device with operation 210, as `relay_link.identity_bytes` writes them, and empty bytes when the person signs out. The key stays in that worker and in the library. Operation 211 says that the network changed. Without an account the key is made up for as long as the app runs, and only direct ways work. Who already looks at something keeps the endpoint that they started with. A simulator passes its UDID to `client.mac_viewer.live.run_simulator`. Channel 8 carries at most 4096 bytes per message in each direction.

## Bot call audio

A voice worker opens its own handle with operation 100. This uses the same native library and Opus build as screen sharing. It opens a UDP socket, with no capture device or screen endpoint. The caller supplies mono signed 16-bit little-endian PCM at 48 kHz. Only the application talks to the bot host. Send the offer as `sdp` with the bot session ID to `POST /v1/voice/calls`, and give the returned answer to the peer. Keep the returned call ID for hangup. Handles are single-owner and use the same reply copy (98) and close (99) operations as screen sharing.

| Operation | Input | Reply |
| --- | --- | --- |
| 101 | Empty | Audio and events SDP offer |
| 102 | SDP answer | Empty on success |
| 103 | Empty | Pump UDP and timers. Returns `connecting`, `connected` or a terminal failure description |
| 104 | 960 microphone samples | Encode and queue a 20 ms packet |
| 105 | Empty | Render 960 samples, including silence while buffering |
| 106 | Empty | Next text data channel message, empty when drained |

The worker pumps more often than the 20 ms audio cadence. On idle or hangup, close the handle and stop pumping. The first implementation gathers a single local IPv4 host candidate. It needs a reachable UDP peer and has no TURN fallback.

### Reproducing the audio measurements

Run `packages/blood/screen_media/channel/build.sh test --release voice -- --nocapture`. The loopback test uses two local peers. The second responds as soon as its playout detects a generated signal. Its elapsed time includes both 80 ms buffers and packetization, and excludes connection setup, audio hardware and provider response time.

For a speech comparison set `VOICE_FIXTURE` to an absolute scratch directory containing `input.raw` in the format above, with at least two seconds of synthetic speech. The impairment test writes `clean.raw` and `loss.raw` there. It drops one packet per twenty at varying positions, varies delay from 0 to 80 ms, and playout runs every 10 ms. Compare each output with the same input after aligning by cross-correlation. The test also runs without files on generated samples.

# Terminal engine decision

Keep the Blood terminal in the pane. Use the repository's pinned Ghostty VT as the comparison implementation and the machine's existing screen authority. The decision is about the view of an attached session. A client never launches a local shell for a remote workspace.

## What we checked

The Swift view embeds a GhosttyKit surface. Its AppKit input, font and drawing hooks do not transfer to a Blood pane. The Giftapfel reference checkout inspected for this decision has no terminal surface to reuse. The Blood server already builds the static Ghostty VT library in its native host. The TypeScript terminal uses the pinned WebAssembly build in packages/terminal/resources.

The Blood implementation already has a streaming parser, primary and alternate grids, scrollback with stable absolute row numbers, reflow, wide-cell tails, combining characters, OSC 8 links, selection, search across wraps and styled runs. It handles mouse tracking, SGR coordinates, bracketed paste, focus reports and terminal replies. It exposes exactly the cells the kit needs without coupling rendering or host handles to a process. Keeping the same engine on the three clients also lets ordinary tests split input at every byte.

Its gaps are real. The original engine reported mode 2026 as unknown and ignored keyboard enhancement negotiation and OSC 133. Test these alongside restoration. Keyboard input follows the [Kitty protocol](https://sw.kovidgoyal.net/kitty/keyboard-protocol/). Keep the keyboard stack per screen. Painting and input methods are the client's responsibility even with libghostty-vt. Shape equal-style runs together and take pointer positions from cell coordinates. Never infer the number of columns from a glyph's advance.

Ghostty would reduce parser maintenance. It would also require another native binding, build artifacts and a way to extract cells, attributes, links and row changes on each platform. If replay from the machine diverges, prefer a verified common screen representation or the same pinned VT implementation over adding guesses to the pane. A benchmark of the bundled WebAssembly engine measures parsing, not Ghostty.app frame rate.

## Ownership

The machine owns the PTY, working directory, output sequence and the high-water mark of input accepted for each writer. A pane owns its viewport, IME composition and selection. Reattaching names an existing identity. It never silently creates a replacement. Starting over is an explicit command. Replayed bytes may rebuild the grid but may never issue terminal replies, touch the clipboard or execute a first command.

## First measurements

Run `sh packages/blood/scripts/tool.sh terminal_speed` through the build queue. At 120 columns by 36 rows, send 200 chunks of 256 lines each, then time 1,000 individual key echoes. The Blood probe includes encoding and reading the cursor row. The comparison uses the bundled Ghostty VT WebAssembly module through `createVtTerminal`, with the same chunks, followed by writing one character and reading terminal state. Times include contention on a shared Apple silicon Mac.

| Work | Blood, two runs | Bundled Ghostty VT, one run |
| --- | --- | --- |
| Plain text, 3,481,600 bytes | 46–111 ms | 167 ms |
| Colored log, 2,508,800 bytes | 39–89 ms | 276 ms |
| Key echo, median / p95 | 0.8 / 1.3 μs | 2.2 / 15.3 μs |
| Peak resident process size | 30 MB | 93 MB including Bun |

Blood retained 10,036 rows after each flood. Process sizes include different runtimes. These probes measure engine work only.

## Pane measurements

Build the client with `node scripts/heavy.mjs ./b build client.main -o build/client`. Run this from the repository root through the build queue.

```sh
node scripts/heavy.mjs build/client --samples --open add-skin-tones-to-the-picker --dark --headless --bench --script apps/client/speed/terminal.txt
```

The script opens Terminal, types 40 characters, sends a 10,000-line colored build log in one write and scrolls back through it in two seconds. Shift+Home covers the last few rows after rounding. For each mark, `response_ms` measures through the first frame submitted after the sample echo. It includes dispatch and building the log. A missing sample means no such frame arrived before the next mark. The ordinary `ms` field includes later animation and settling.

For the Swift comparison, attach the app's pinned GhosttyKit to a detached 100 × 49 cell AppKit surface at 2×. Loop host-managed input back into the surface. Time text input through the next changed IOSurface, feed the same prebuilt log and advance 150 rows per wheel event until the scrollbar reaches zero. Neither run uses a visible window or includes server latency. The Mac was busy with other builds.

| Back-to-back run | Blood client | Swift GhosttyKit surface |
| --- | --- | --- |
| 40 key echoes, median / p95 | 15.9 / 66.0 ms | 6.0 / 89.6 ms |
| 10,000 lines through first frame | 21.1 ms | 95.3 ms |
| Scroll frames | 134 in 2.03 s | 67 of 67 steps |
| Scroll, median / p95 | 0.51 / 2.84 ms CPU per frame | 6.03 / 15.81 ms through surface change |
| Peak resident process size | 74.0 MB | 58.2 MB |

Blood was slower on median echo and used more memory. The memory comparison includes the full Blood client and only the Swift pane. Blood reported 41 missed refreshes across the whole script at 120 Hz. The scroll gestures and timing boundaries differ, so the scroll times cannot establish which pane is faster. Neither measurement reaches physical display scanout.

The client now drains ready terminal events as soon as the pane registers the request. Large local wheel deltas no longer lose distance to the 100-event cap for applications. Under different load another Blood run took 30.5 ms per median echo (39 of 40 measured) and 45.0 ms for the flood. A separate GhosttyKit run took 2.0 ms and 14.7 ms. The flood ranking reversed between runs. Repeat on an idle machine before drawing conclusions.

## Protocol checks

Pass local PTY capture paths after `terminal_speed` to compare the serialized screen after a single write and after one byte per write. The tool prints counts and discards terminal replies. Keep the captures private and outside the source tree.

Vim, htop, tmux and lazygit entered and left the alternate screen. tmux, lazygit and Codex used synchronized output. The pane holds the previous picture through mode 2026 and releases it on reset or timeout. lazygit, Claude Code and Codex negotiated Kitty input. The two coding tools ran only through startup while signed out in an isolated home with network access denied. A zsh fixture emitted OSC 133 prompt, input, command and exit markers.

Chunk-independent replay checks the final grid. Separate tests check the intermediate synchronized picture, prompt events, exit status and Kitty bytes. Shifted ASCII letters support alternate codes. Physical layout keys and modifier changes during IME composition still need platform tests.

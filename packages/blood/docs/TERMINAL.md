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

Blood retained 10,036 rows after each flood. Process sizes include different runtimes. These probes measure engine work only. Native GhosttyKit, frame presentation, input methods and remote echo latency still need separate comparisons.

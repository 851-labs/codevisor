# Strict transition review

From the Blood directory, run `node parity/review.mjs <review.json>` with the
repository's Node and Sharp. This optional read-only check combines the
[transition verifier](motion.md) with [static comparisons](README.md#compare-a-window).
It leaves both standalone commands unchanged. The focused synthetic suite is
`node --test parity/review.test.mjs`.

Use this profile for a finite action with at least one measurable icon visible
at every checkpoint. Capture the two windows independently, from before the
event through rest. Keep the captures, review and reports local. Have a second
reviewer verify the event, phase coverage, actual frame scales, clocks, controls,
icons, expected end state and budgets before scoring. Retain the approved plan
separately. Changing a pin, threshold or checkpoint needs fresh review.

## Plan

This example has 32 frame pairs, two staggered moving regions and a stationary
toolbar. Pair 26 must be at or after 420 ms on each clock and pair 31 at least
80 ms later. Replace the example indices, times, names and digest placeholders
with reviewed values for your action.

```json
{
  "reviewed": true,
  "manifest": { "path": "run/manifest.json", "sha256": "<manifest digest>" },
  "scale": 2,
  "minDurationMs": 420,
  "quiet": { "fromIndex": 26, "minMs": 80, "maxRate": 0.002, "maxDelta": 1 },
  "requiredIcons": [{ "name": "split-mark", "region": "toolbar" }],
  "checkpoints": [
    { "index": 0, "path": "before.json", "sha256": "<baseline fixture digest>" },
    { "index": 7, "path": "divider.json", "sha256": "<divider fixture digest>" },
    { "index": 19, "path": "pane.json", "sha256": "<pane fixture digest>" },
    { "index": 31, "path": "after.json", "sha256": "<settled fixture digest>" }
  ]
}
```

All fields shown are required. Use UTF-8 JSON without a BOM, extra fields or
duplicate keys. Paths to the manifest and fixtures resolve from the plan's
directory. PNG paths resolve from the manifest's directory. Use trusted local
paths on a stable filesystem. SHA-256 pins are 64 lowercase hex digits over the
original file bytes, including any final newline. A reserialized file needs a
new pin.

1. Use an ordinary reviewed transition manifest. Include **every** required
   control in `reference.requiredRegions` and `regions`, including stationary
   ones. Each needs a unique name and distinct logical rectangle. Overlap is
   allowed. The manifest pins every Swift PNG and defines the one-to-one pairs.
   Its shared scale (1 or 2) must equal the plan and every fixture scale.
2. Use complete reviewed `compare.mjs` fixtures. Each fixture's reference
   width, height and Swift PNG digest must match that pair. Include the exact
   manifest region set by name and geometry, in any order. Specify both raw
   and non-icon budgets for the whole window and each region. Choose tight
   budgets for the control itself so a small defect cannot hide in a window
   average. The verifier never regenerates budgets or approvals.
3. List each required icon once by slot name and containing region. Each
   fixture must include exactly these slots, fully inside their named regions.
   A slot can move within its region between checkpoints. Every slot requires
   `artworkSha256` for the independently approved Blood strokes at that
   phase. Hash the entire physical slot in row order, one byte per pixel
   (1 for measured ink, 0 for background). Inspect the drawing and action
   before approving it. Geometry and weight alone can accept a mirrored mark.

## Timing and rest

Use zero-based integer indices in strictly increasing order. Include the
baseline at index 0, at least one moving checkpoint, and the final pair.
Each interior checkpoint must precede `quiet.fromIndex`. For the same intended
mover on both sides, the interval ending at that checkpoint and at least one
later interval through the tail anchor must both show activity on both sides.
Each of these pairs must overlap for a positive duration after the event. Every
`motion.expected: true` region needs such coverage. Multiple movers can share
a checkpoint. Use separate checkpoints when phases differ.

Choose `minDurationMs` from the expected full action including delays and
later phases. Set it and the quiet limits before examining candidate results.
Use actual event-relative monotonic timestamps on each side. No FPS estimate,
score percentage, curve fit, monotonic easing or fixed phase split is used.
The underlying transition activity, sampling, overlap and error gates still
apply, including its two meaningful active intervals per mover.

| Field             | Inclusive limits              | Meaning on each side                                                                                                                                |
| ----------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `minDurationMs`   | 1–30000                       | Earliest tail anchor relative to event zero. Pre-event time and the tail cannot pad it.                                                             |
| `quiet.fromIndex` | 2 through final index minus 2 | First settled sample. The interval arriving here may still move.                                                                                    |
| `quiet.minMs`     | 50–30000                      | Minimum elapsed time from anchor through final sample, spanning at least two complete intervals.                                                    |
| `quiet.maxRate`   | 0–0.01                        | Maximum mean absolute premultiplied RGBA channel change per millisecond in each subsequent interval. Each must also be inactive under the manifest. |
| `quiet.maxDelta`  | 0–2                           | Maximum absolute change of any decoded 8-bit RGBA channel from the anchor at any subsequent sample.                                                 |

These are conservative review limits for static UI at rest. Zero requires
exact stability. Both quiet checks cover every region on each
side independently. Comparing every tail frame to the anchor catches local
drift and excursions even when averaging over a large region hides them.
For a stationary region, the same pixel limit also applies to every frame
relative to the initial baseline, including frames between checkpoints.
The manifest's stationary rate check still runs throughout.

## Results and limits

`await reviewTransition(path)` returns a report with `ok`, `issues`,
`manifestSha256`, the full `transition`, `quiet` measurements by side and
region, and `checkpoints` containing `index`, `fixtureSha256` and the static
`report`. Inspect nested icon issues for artwork details. Invalid inputs,
integrity failures and comparator exceptions reject the promise. The CLI
prints JSON to stdout and exits 0 only on success. On exceptions it prints
`{ "ok": false, "issues": ["…"] }` and exits 1.

- The verifier rereads the original PNG paths and checks both byte digests
  against the transition report. Those checked buffers go directly to
  `comparePngs`. There is no registration, shifted search, resampling, new
  redaction or masking of raw evidence. The comparator's existing non-icon
  metric still excludes measured ink separately. Its raw budgets always apply.
- File aliases and entirely byte-identical sequences fail the base verifier.
  This profile also rejects entirely identical decoded sRGB RGBA sequences
  after re-encoding. Individual pairs may match. A difference does not prove
  provenance, and truly pixel-identical independent runs will fail this check.
- A digest binds bytes. It cannot authenticate a reviewer, verify the physical
  scale or clock, detect a dishonest control inventory, or prove a frozen
  intermediate state is the correct endpoint. Keep the reviewed plan trusted
  and the files unchanged throughout verification. Candidate PNG digests are
  observed during the run. Archive the report to identify that run.
- Only the chosen checkpoints receive full static and artwork checks. Use the
  manifest's per-frame raw limits for the intervals between them. Activity
  between samples or after the clip is unobserved. A quiet pause can resemble
  rest if the declared duration or tail is too short. Review the complete
  action and its settled reference independently.

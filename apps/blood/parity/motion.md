# Compare a transition

From the Blood directory run `node parity/transition.mjs <manifest.json>`. The read-only CLI uses the repo’s Node and Sharp. It prints JSON to stdout and exits 1 on failure. Invalid inputs get a diagnostic. Comparisons retain all measurements on failure. Synthetic controls run with `node --test parity/transition.test.mjs parity/transition-frames.test.mjs`.

Capture the same action independently in matching live windows. Blood’s [headless capture](../client_window.blood) skips motion. For a trailing split, Swift’s `WorkspaceSplitView` reveals the divider over 220 ms, then fades in the pane over 200 ms. Cover [both phases](../motion/README.md) through rest with separate regions.

Review Swift frames, times, required regions and limits before scoring Blood. Keep evidence local. This strict example shows only the first three samples. Extend both lists and replace the placeholders with lowercase SHA-256 hashes of the original Swift PNGs.

```json
{
  "reviewed": true,
  "event": "split.trailing",
  "scale": 2,
  "maxGapMs": 25,
  "maxSkewMs": 5,
  "reference": {
    "sourceId": "swift",
    "buildId": "macos-42",
    "width": 2560,
    "height": 1640,
    "requiredRegions": ["divider", "pane"],
    "frames": [
      { "atMs": -4, "path": "swift/0.png", "sha256": "<hash-0>" },
      { "atMs": 12, "path": "swift/1.png", "sha256": "<hash-1>" },
      { "atMs": 29, "path": "swift/2.png", "sha256": "<hash-2>" }
    ]
  },
  "candidate": {
    "sourceId": "blood",
    "buildId": "blood-73",
    "frames": [
      { "atMs": -3, "path": "blood/0.png" },
      { "atMs": 13, "path": "blood/1.png" },
      { "atMs": 30, "path": "blood/2.png" }
    ]
  },
  "regions": [
    {
      "name": "divider",
      "x": 772,
      "y": 60,
      "width": 508,
      "height": 12,
      "raw": { "mae": 0, "max": 0, "changedPercent": 0 },
      "motion": {
        "expected": true,
        "activeRate": 0,
        "maxRateError": 0,
        "maxRelativeError": 0,
        "maxOnsetMs": 1,
        "minOverlap": 0.95
      }
    },
    {
      "name": "pane",
      "x": 800,
      "y": 90,
      "width": 450,
      "height": 600,
      "raw": { "mae": 0, "max": 0, "changedPercent": 0 },
      "motion": {
        "expected": true,
        "activeRate": 0,
        "maxRateError": 0,
        "maxRelativeError": 0,
        "maxOnsetMs": 1,
        "minOverlap": 0.95
      }
    }
  ]
}
```

## Capture contract

- Give each run distinct source and build IDs. Paths resolve from the manifest. Use separate still 8-bit PNGs up to 128 MiB each. Aliases and entirely byte-identical streams fail. IDs, review and timing rely on truthful capture records.
- Measure `atMs` from the input event on each run’s monotonic clock. The first two frames must bracket zero, inclusive. Pair 3–600 samples by index, once each. Gaps must be 1 ms to `maxGapMs` (cap 50 ms). `maxSkewMs` cannot exceed 10 ms or half the gap limit. No sorting, retiming, interpolation, alignment search or shifting.
- Every PNG must match the reviewed physical size. Specify each required region once, in integer points from the top left at 1× or 2×. Limits are 1–64 regions and 2560 × 1600 points. Regions may overlap, but two names cannot use the same `x`, `y`, `width` and `height`. Raw and motion limits apply only to the listed areas.

## Whole-frame checks

Static comparisons and every transition pair use the same checks, including the baseline and final sample. These checks require no manifest fields.

- Alpha must match exactly at every pixel, including pixels outside all regions and partially transparent corner pixels.
- Each window must be opaque except at rounded corners, even when both images match. The sum of a non-opaque pixel’s distances from the nearest horizontal and vertical edges must be less than the smaller of `32 × scale` pixels and `floor((shorterSidePixels - 1) / 2)`. In each direction toward those edges, the pixel must touch the edge or have a non-opaque neighbor.
- Both captures must contain visible detail. A capture is blank if, in each RGB channel separately, at least 99% of its fully opaque pixels fall within two adjacent 8-bit values. This includes uniform fills and rejects isolated specks on an otherwise flat window when they occupy at most 1% of the opaque area.

## Reading the report

- Each pair reports `alphaMismatches` across the entire window and `issues` for the whole frame. These issues also appear in the top-level list. A failed frame still contributes all region and interval measurements. Overlapping regions each report their own counts, so their sum can differ from the whole-frame count.
- Each frame must meet its region’s raw limits. RGB mean absolute and peak errors use 0–255. Alpha differences count in every channel and always fail. Changed pixels include count and percent (0–100).
- Each interval uses signed changes in premultiplied sRGB and alpha per elapsed ms on each side. Rate is mean absolute channel speed. `maxRateError` caps the mean absolute difference between signed rates at matching pixels per interval. `maxRelativeError` bounds the sum of the interval errors divided by the sum of both sides’ rates. Each term is weighted by the interval’s post-event duration on the Swift clock. This prevents oversampling a short interval from hiding reversed motion elsewhere. The limit must be below 1 for motion.
- Rates above `activeRate` mark active intervals. Check stationary controls (`expected: false`) across the entire capture, including the baseline interval ending at time zero. At least one region must expect motion. A mover needs two or more active intervals per side with positive time after zero. In at least two of them, speed multiplied by post-event duration must reach 10% of that side’s peak interval movement. Estimate that peak using the entire observed change in each interval that ends after zero. This keeps a large jump across zero from shrinking the threshold. A single jump with a tiny follow-up fails. Onset is the first active interval’s end. `maxOnsetMs` cannot exceed the gap limit. `minOverlap` sets a positive floor on active intersection time divided by union time (0–1). Missing onsets and undefined ratios are `null`.

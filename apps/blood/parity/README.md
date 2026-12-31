# Blood visual checks

## Developer UI gallery

The gallery is only available through the development launcher. Packaged apps reject the interactive Playground. Run the gallery or export a local frame. Both use the same Blood drawing code as the app.

```sh
node apps/blood/dev.mjs playground --dev
node apps/blood/dev.mjs playground --section motion --dev --no-build --dark
node apps/blood/dev.mjs playground --section materials --dev --no-build --size 1120x760 --scale 2 --output tmp/evidence/materials.png
```

Choose `marks`, `controls`, `materials`, `type`, `composer` or `motion`. Switch the theme in the title bar, drag the lens across different backgrounds, and scrub the Send transition. In Motion, edit the streaming sample or replay the sidebar fold and chevron rotation. The composer uses a local example model and keeps submitted text in memory. The playground never opens a worktree reader, sends prompts or saves preferences. Reduce Motion disables playback. The time buttons still show individual frames.

## Draw an icon

The paths in [mark_art.blood](../mark_art.blood) are original Codevisor drawings. The names also serve as aliases for existing server, bot and settings values. Rendering uses the same geometry on Windows and macOS, including native Mac menus and the status item. Full-color file artwork, provider logos, system file previews and bot portraits have their own image loaders.

Draw on a 24-unit square. Keep the center of mass near the middle and leave room for the heaviest stroke. Use tangent curves, rounded terminals and consistent corner radii. Use `R` for a rounded frame. Its straight edges meet quarter circles without doubled round caps. Keep text labels and hit targets separate from the ink.

Check at 12 points as well as display size, on light and dark backgrounds at 1× and 2×. The renderer gives fine strokes slightly more weight at small sizes. Each platform’s renderer handles edge coverage for the same artwork and weight.

- [Shopify Polaris](https://github.com/Shopify/polaris-react-archive/blob/main/polaris.shopify.com/content/design/icons/creating-icons.mdx) informed the optical sizing of round and square forms.
- [Uber Base Web](https://github.com/uber/baseweb/blob/main/src/icon/styled-components.ts) informed sizing and inheriting the surrounding component's color.
- [Apple's symbol guidance](https://developer.apple.com/design/human-interface-guidelines/sf-symbols) informed weight matching and use of secondary color.

Use `symbol` for a regular glyph, `weighted_symbol` for regular through bold (0–3), or `codevisor_mark` with a `MarkStyle` for a custom strength, accent, rotation or mirroring. Set `light_on_dark` for reversed line work on dark controls. This compensates for the extra visual weight of bright antialiased edges. The point size controls the optical scale. The canvas slot controls alignment and footprint. The parent button owns the accessible name. Test both ordinary and highlighted ink.

Add the semantic key to a group and its geometry to `mark_path`. Separate commands and operands with single spaces. Coordinates allow one decimal place. Keep both interpreters in sync when adding a command.

| Instruction                          | Geometry                              |
| ------------------------------------ | ------------------------------------- |
| `M x y`, `L x y`, `Q cx cy x y`, `Z` | Move, line, quadratic curve and close |
| `R x y w h r`, `B x y w h`           | Rounded outline and filled rectangle  |
| `O x y r`, `D x y r`                 | Ring and dot                          |
| `T x1 y1 x2 y2 x3 y3`                | Filled triangle                       |
| `W width`                            | Stroke width before weight scaling    |
| `A`, `P`                             | Accent and primary ink                |

Inspect it in `node apps/blood/dev.mjs playground --section marks`. Select any tile for a live size and weight comparison. Choose a variation to apply it to the gallery, then press Escape to return to the tile. Check each weight, mirror, two tones and both appearances. The catalog tests exercise the canvas limits and the macOS test renders every path through Core Graphics.

## Compare a window

Use matching window content, dimensions, active state, scale, appearance, scroll position and animation phase. Capture each app independently. Keep private screenshots, hashes and local review fixtures outside Git. Choose the required regions, reference glyph rectangles and limits by inspecting Swift before scoring Blood. Keep these fixed over subsequent iterations. Have a second reviewer check the fixture and any edits to the limits. `reviewed` records this decision and cannot establish who made it.

```sh
node apps/blood/parity/compare.mjs tmp/evidence/swift.png tmp/evidence/blood.png tmp/evidence/review.json --diff tmp/evidence/diff.png
```

The CLI writes a JSON report to stdout. It exits unsuccessfully on an invalid fixture, a mismatched image or any failed check. A new diff file contains the unshifted RGB differences, with the alpha delta counted in every channel. Native window corners can differ from rectangular headless output. They remain in the metrics and unequal alpha always fails. No cropping, resizing, registration or correction is applied.

For a standard chat with docked panels, [swiftFixtureDraft](fixtures.mjs) can suggest the first set of rectangles. It works from logical layout dimensions alone. For instance, to start with a 1280 × 820 point development window on a 2× screen, run this from the repo root.

```sh
node --input-type=module <<'JS'
import { swiftFixtureDraft } from "./apps/blood/parity/fixtures.mjs"

const draft = swiftFixtureDraft({
  width: 1280, height: 820, scale: 2, screen: "chat",
  sidebarWidth: 270, inspectorWidth: 0, development: true,
  sets: ["titlebar", "sidebar", "composer"]
})
console.log(JSON.stringify(draft, null, 2))
JS
```

The draft assumes the sidebar is at the top and the ordinary composer has one row of controls. For a single-line `newChat` use `inspectorWidth: 0`. When adding `"inspector"` for a chat, set its actual docked width and choose `inspectorOverflow` from `none`, `left`, `right` or `both`. Use zero for a hidden column. Inspect each slot against the Swift capture, add regions for the actual content and record its digest and review before comparing. The draft cannot pass as a reviewed fixture.

The example below uses strict zero budgets. Replace the illustrative digest with the SHA-256 of the reviewed Swift PNG. Width and height of the PNG are physical pixels. All rectangles use integer logical points measured from the upper left. Give every region and the entire window separate raw and non-icon limits. `mae` is mean absolute channel error. `max` and `p99` use each pixel's largest channel difference. `changed` counts changed pixels and `changedPercent` is on a 0–100 scale.

```json
{
  "reviewed": true,
  "reference": {
    "sha256": "0000000000000000000000000000000000000000000000000000000000000000",
    "width": 1280,
    "height": 820
  },
  "scale": 1,
  "slots": [{ "name": "sidebar", "x": 232, "y": 15, "width": 24, "height": 23 }],
  "regions": [
    {
      "name": "toolbar",
      "x": 0,
      "y": 0,
      "width": 1280,
      "height": 52,
      "budgets": {
        "raw": { "mae": 0, "changed": 0, "changedPercent": 0, "max": 0, "p99": 0 },
        "nonIcon": { "mae": 0, "changed": 0, "changedPercent": 0, "max": 0, "p99": 0 }
      }
    }
  ],
  "budgets": {
    "raw": { "mae": 0, "changed": 0, "changedPercent": 0, "max": 0, "p99": 0 },
    "nonIcon": { "mae": 0, "changed": 0, "changedPercent": 0, "max": 0, "p99": 0 }
  }
}
```

Each small, non-overlapping icon slot must include an undisturbed background ring. Slots can occupy at most 1% of the frame in total and each side is limited to 24 points. By default, only pixels measured as ink in both passing icons inside the Swift bounds are excluded from `nonIcon`. After independently reviewing the replacement drawing, you can pin its `artworkSha256` on that slot to include ink from either design inside those same bounds. The digest covers the entire physical slot in row order with four bytes per pixel. For measured ink, record the largest absolute channel difference from the median background followed by red, green and blue. Background pixels contribute four zero bytes. This binds the position, strength and color of each stroke. Older one-byte silhouette pins fail the new check. Reinspect the original approved capture before updating a pin. Never regenerate approvals automatically. Empty space in both designs stays in the comparison. Missing, cropped, shifted, resized, low-contrast or substantially recolored symbols fail independently. Plates, badges, text, multicolor images and dynamic backgrounds should stay in the raw comparison. Review the shapes side by side as well. A matching ink distribution cannot tell you whether the drawing conveys the right action.

Run `node --test apps/blood/parity/*.test.mjs` with the repository dependencies installed. Negative controls include moving, shrinking and tinting ink, changing the input files, and introducing unexpected transparency.

## Compare interactions

Run these commands from `apps/blood`. Use separate Swift and Blood recordings made with the same synthetic content, window size, display scale, scroll offsets, focus and pointer state.

```sh
node parity/controls.mjs swift.json blood.json probes.json
node ci/icon-audit.mjs
```

Record the probes before measuring Blood. The fixture contains `scale` (1 or 2), `controls` and `probes`. Give each control a unique `id`, choose `kind` from `field`, `button` and `overlay`, and add `glyphSlot: true` when measuring the icon slot. Use window-local top-left logical coordinates for each `{x,y}` probe. The grid includes every physical pixel center and the seams halfway between. Include corners, holes, covered areas and neighboring pixel centers on both sides of each edge. Reset the state before every probe.

Record each snapshot in one coordinate system. Use logical units, rectangles with `x, y, width, height` and points with `x, y`.

- Set `source` to `swift` or `blood`. Supply `scale`, `origin` (`bottomLeft` or `topLeft`), the content rectangle `window` and `context` with `content`, `state`, `scrollX` and `scrollY`.
- Record each entry of `controls` by `id` and `kind`. Include `bounds`, `hitBounds`, and boolean `selected`, `pressed` and `disabled` states. Include `labelOrigin` on fields and a `glyphSlot` rectangle when requested. Use `"empty"` for measured inactive hit bounds. Unknown bounds (`null`) fail.
- For each point, record an entry of `hits` containing `x, y, owner, pressed, action, focus, dismissed`. Use the semantic control ID for each outcome and `null` for a measured absence. Hit test through the actual window. Observe the press, release and resulting action or focus in an isolated handler. A layout or accessibility frame alone cannot establish a hit.
- Check the issue list even if the rectangles look identical. Geometry and spacing allow half a physical pixel. Ownership must agree exactly at each sampled point. Untested locations remain unknown. See [sample measurements](control-fixtures.mjs) and [edge probes](controls.test.mjs).

The CI artwork audit checks catalog paths, known symbol mappings and direct system icon calls. It cannot determine the intent of every runtime name or substitute for reviewing the rendered marks and their accessibility descriptions.

## Compare motion

Use the [transition check](motion.md) for an ordered sequence and the [strict review](review.md) for a finite animation with pinned icon strokes, intermediate frames and a settled tail. Static PNGs alone cannot establish timing. Use the same capture method on both sides. Native macOS windows can have transparent rounded corners where offscreen frames are opaque. Keep those pixels in the score.

Use `diagnoseCadence({ referenceMs, candidateMs, maxGapMs, maxSkewMs })` from `cadence.mjs` to check event-relative sample times before decoding images. It reports either aligned timestamps or an inconclusive sequence with the offending intervals. Preserve the original times and all frames. Recapture a missed interval instead of sorting, padding or shifting samples. Aligned timing alone says nothing about the pixels or the action performed.

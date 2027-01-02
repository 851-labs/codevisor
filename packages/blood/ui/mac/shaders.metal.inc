// Owned Metal shaders for ui (libs/ui/mac/shaders.metal.inc):
// - Instanced 80-byte QuadInst: continuous squircle corners, crisp 1px borders,
//   Wallace analytical Gaussian box shadows (polynomial erf), rounded clip, Jimenez dither.
// - Instanced 32-byte GlyphInst: CoreText R8 4-subpixel-bin atlas blended as encoded sRGB,
//   a run in motion moved between pixels by its fractional origin, BGRA8 color-glyph atlas
//   (color_glyph_fs), and BGRA8 icon/symbol/emoji atlas (icon_fs) sharing glyph_vs.
// - Instanced 64-byte StrokeInst: quadratic Bézier and circle-arc distance fields, an arc-length
//   window with a feathered tail, dashes, and round caps, so a canvas line is one instance.
// - Glass quads (kind 2 a surface, 3 a pill): a smooth outward normal, a top-down wash, a Fresnel edge
//   glow and an inner specular rim lit from above and at the corners.
// - Instanced 64-byte ImageInst: an uploaded RGBA8 texture or an external texture slot stretched over
//   a rect, clipped and tinted.
// - Glass (kind 6), what was drawn before it through the levels of one blurred texture (fs_blur, fs_glass), and
//   bars and materials (QUAD_FROST), which blur only what is under them (fs_film, fs_edge).
// QuadInst, GlyphInst, StrokeInst, ImageInst and FrameUniforms, with their layout asserts,
// are ui_types.metal.inc, derived from libs/ui/gpu_abi.blood with the same layouts as ui_types.h.
#ifndef UI_TYPES_METAL
#include "ui_types.metal.inc"
#endif
#pragma METAL fp contract(off)

struct QuadVOut {
    float4 pos       [[position]];
    float2 pt;
    uint   iid       [[flat]];
};

// index(0) is premultiplied color and index(1).a how much of the target it hides, which is the color's own
// alpha for all but glass (fs_glass).
struct QuadFOut {
    float4 color [[color(0), index(0)]];
    float4 mask  [[color(0), index(1)]];
};

static inline float txb_srgb_encode(float l) {
    return (l <= 0.0031308f) ? (l * 12.92f) : (1.055f * pow(max(l, 0.0031308f), 1.0f / 2.4f) - 0.055f);
}

// Core Animation blends sRGB-encoded values, and so does every target here: the pixel formats are
// plain unorm and blending happens on encoded, premultiplied color. Colors arrive linear and
// premultiplied; this is the one conversion. Each fragment converts its inputs first and then only
// mixes encoded color, so 10% white over a gray is the same pixel AppKit makes.
static inline float4 to_target(float4 c) {
    if (c.a <= 0.0f) return c;
    float3 l = c.rgb / c.a;
    return float4(float3(txb_srgb_encode(l.r), txb_srgb_encode(l.g), txb_srgb_encode(l.b)) * c.a, c.a);
}

// Linear Display P3, as sRGB with values outside 0 to 1 for the colors that sRGB has no place for.
static inline float3 p3_to_srgb(float3 c) {
    return float3(1.2249401f * c.r - 0.2249402f * c.g, 1.0420571f * c.g - 0.0420569f * c.r,
                  1.0982735f * c.b - 0.0196376f * c.r - 0.0786361f * c.g);
}

// The same for premultiplied P3. The curve goes on below 0 as it does above. A target of 8 bits cuts off what it
// can't hold, and a wide one keeps it (UI_WIDE_FORMAT).
static inline float4 p3_to_target(float4 c) {
    if (c.a <= 0.0f) return c;
    float3 l = p3_to_srgb(c.rgb / c.a), m = abs(l);
    return float4(sign(l) * float3(txb_srgb_encode(m.r), txb_srgb_encode(m.g), txb_srgb_encode(m.b)) * c.a, c.a);
}

static inline float txb_srgb_decode(float e) {
    return e <= 0.04045f ? e / 12.92f : pow((e + 0.055f) / 1.055f, 2.4f);
}

// Ink that moves what is under it by its strength, up for a light one and down for a dark one (Color.vibrant), as
// words on glass do on the Mac. The pipeline for dark ink subtracts (dark_ink in metal_mac.m), and neither covers
// anything.
static inline float4 vibrant_ink(half4 color) {
    float4 c = to_target(float4(color));
    return float4(color.g < 0.2h * color.a ? c.a - c.rgb : c.rgb, 0.0f);
}

static inline QuadFOut quad_over(float4 c) {
    return QuadFOut { c, float4(0.0f, 0.0f, 0.0f, c.a) };
}

static inline float2 to_ndc_pt(float2 pt, float2 viewport_pt) {
    float2 vp = max(viewport_pt, float2(1.0f));
    return float2((pt.x / vp.x) * 2.0f - 1.0f, 1.0f - (pt.y / vp.y) * 2.0f);
}

// Derive logical point coordinates directly from the rasterized fragment position instead of
// barycentrically interpolated vertex attributes, so every primitive sharing a pixel center
// computes the exact same bit-for-bit `pt` for clipping and sharp rectangle coverage (b1839).
static inline float2 frag_pt(float4 pos, float2 viewport_pt, float2 target_px, float scale) {
    float s = max(scale, 1e-4f);
    float2 vp = max(viewport_pt, float2(1.0f));
    float2 px = max(target_px, float2(1.0f));
    return select((pos.xy * vp) / px, pos.xy / s, px == vp * s);
}

// Slots in the clip table the host uploads (UI_CLIP_CAP in ui_clips.h / MAX_CLIPS in the hosts).
// A clip index at or past this bound is treated as unclipped here, but the hosts drop it first.
// Half-open [x0, x1) x [y0, y1) prevents double-blending or 1px gaps at fractional-scale edges.
static inline bool clip_reject(float4 c, float2 pt) {
    if (!any(c != 0.0f)) return false;
    return !(c.z > 0.0f) || !(c.w > 0.0f) ||
           pt.x < c.x || pt.x >= c.x + c.z ||
           pt.y < c.y || pt.y >= c.y + c.w;
}

// Where the continuous corner of radius 1 begins, along each side.
constant float SMOOTH_REACH = 1.528665f;

// How far a point is from a corner of Core Animation, which bends ever more on its way in and out instead of all at
// once. `q` is how far the point is past the two sides, below 0 inside. `circle` goes from 0 to 1 as the box becomes a
// pill, whose ends are plain half circles. Measured on macOS 27, and within 0.07 points of SwiftUI's own path.
static inline float corner_edge(float2 q, float r, float circle) {
    float reach = r * SMOOTH_REACH;
    float2 in = q + mix(reach, r, circle);
    float2 a = max(float2(0.0f), (q + reach) / reach);
    float len = length(a), larger = max(a.x, a.y);
    float slope = larger == 0.0f ? 0.0f : saturate(min(a.x, a.y) / larger);
    float bulge = (((-0.926054f * slope + 3.15601f) * slope - 3.64122f) * slope + 1.26803f) * slope + 0.268531f;
    float smooth = len + 1.0f - 1.0f / (1.0f - slope * slope * saturate(len) * bulge);
    float round = length(max(float2(0.0f), a * SMOOTH_REACH - 0.528665f)) * 0.65416557f + 0.34583443f;
    return min(max(in.x, in.y), 0.0f) + (mix(smooth, round, circle) - 1.0f) * reach;
}

// The same for what a box clips. `v` is how far inside the point is from both sides of the clip, `r` the radius there.
// `bend` is `squircle_bend` of the box itself: its radius in 64ths of a point, and `circle` as the fraction. What its
// radius is larger is the border between them, so the clip ends where the border does. Away from the corner only the sides
// decide. Saying -r there would make everything see-through while a radius of less than a pixel grows.
constant float FAR_FROM_CORNER = -1e9f;
static inline float clip_corner(float2 v, float r, float bend) {
    if (!(bend > 0.0f)) return (v.x < r && v.y < r) ? length(r - v) - r : FAR_FROM_CORNER;
    float whole = floor(bend), own = whole / 64.0f, border = max(own - r, 0.0f);
    float2 q = -v - border;
    if (min(v.x, v.y) + border >= own * SMOOTH_REACH) return FAR_FROM_CORNER;
    return corner_edge(q, own, bend - whole) + border;
}

// How much of what a clip holds shows where it fades out to the left and the right.
static inline float side_fade(float4 fade, float x) {
    float left = fade.y > 0.0f ? saturate((x - fade.x) / fade.y) : 1.0f;
    float right = fade.w > 0.0f ? saturate((fade.z - x) / fade.w) : 1.0f;
    return left * right;
}

// Exact 4-corner CSG intersection clip coverage in [0, 1].
// All-zero rect is unclipped (1.0); max(radii) <= 0.01 keeps the exact AABB fast path (0 or 1).
// Inherited radii are never shrunk to the sub-rect, avoiding bleed on short lines/nested clips
// and eliminating midline discontinuities when r_i > min(w, h) * 0.5.
static inline float clip_coverage(ClipRect cr, float2 pt, float aa) {
    float4 c = cr.rect;
    if (!any(c != 0.0f)) return 1.0f;
    float x0 = c.x, y0 = c.y, x1 = c.x + c.z, y1 = c.y + c.w;
    if (!(c.z > 0.0f && c.w > 0.0f && c.z < 1e9f && c.w < 1e9f) ||
        !(pt.x >= x0 && pt.x <= x1 && pt.y >= y0 && pt.y <= y1)) {
        return 0.0f;
    }
    float tl = (cr.radii.x > 0.01f && cr.radii.x < 1e9f) ? cr.radii.x : 0.0f;
    float tr = (cr.radii.y > 0.01f && cr.radii.y < 1e9f) ? cr.radii.y : 0.0f;
    float br = (cr.radii.z > 0.01f && cr.radii.z < 1e9f) ? cr.radii.z : 0.0f;
    float bl = (cr.radii.w > 0.01f && cr.radii.w < 1e9f) ? cr.radii.w : 0.0f;
    float max_r = max(max(tl, tr), max(br, bl));
    float shows = side_fade(cr.fade, pt.x);
    if (max_r <= 0.01f) return (pt.x < x1 && pt.y < y1) ? shows : 0.0f;
    float2 qbox = float2(max(x0 - pt.x, pt.x - x1), max(y0 - pt.y, pt.y - y1));
    float d = length(max(qbox, float2(0.0f))) + min(max(qbox.x, qbox.y), 0.0f);
    float4 e = cr.bend;
    if (tl > 0.0f) d = max(d, clip_corner(pt - float2(x0, y0), tl, e.x));
    if (tr > 0.0f) d = max(d, clip_corner(float2(x1 - pt.x, pt.y - y0), tr, e.y));
    if (br > 0.0f) d = max(d, clip_corner(float2(x1, y1) - pt, br, e.z));
    if (bl > 0.0f) d = max(d, clip_corner(float2(pt.x - x0, y1 - pt.y), bl, e.w));
    return clamp(0.5f - d / (2.0f * aa), 0.0f, 1.0f) * shows;
}

struct GlyphVOut {
    float4 pos       [[position]];
    float2 uv;
    float2 pt;
    // The pixel's place in the glyph's bitmap, in texels from its top left.
    float2 cell;
    half4  color     [[flat]];
    uint   clip_ix   [[flat]];
    // How far right of and below the pixel grid the glyph sits, 0..1 pixels: zero for text at rest.
    float2 frac      [[flat]];
    float2 size      [[flat]];
    float4 uv_rect   [[flat]];
};


struct StrokeVOut {
    float4 pos      [[position]];
    float2 pt;
    uint   iid      [[flat]];
};

struct ImageVOut {
    float4 pos      [[position]];
    float2 pt;
    float2 uv;
    uint   iid      [[flat]];
};

// Abramowitz & Stegun 7.1.26 polynomial erf (max error < 1.5e-7) for Wallace analytical box shadows.
static inline float poly_erf(float x) {
    float s = sign(x);
    float a = abs(x);
    float t = 1.0f / (1.0f + 0.3275911f * a);
    float y = 1.0f - (((((1.061405429f * t - 1.453152027f) * t) + 1.421413741f) * t - 0.284496736f) * t + 0.254829592f) * t * exp(-a * a);
    return s * y;
}

// Analytical Gaussian-convolved rounded box shadow. Straight edges stay flush with the box
// (half-plane erf at signed distance d); rounded corners add a 3-point tangential Gauss-Hermite
// curvature correction for the corner arc, smoothed into the straight-edge segments.
static inline float shadow_rounded_box(float2 p, float2 half_size, float r, float sigma, bool sharp) {
    float s = max(sigma * 0.5f, 0.5f);
    float inv_s = 1.0f / (1.41421356f * s);
    float2 qa = abs(p);
    // Sharp rectangle: exact separable Wallace convolution across the entire quad.
    if (sharp) {
        float gx = 0.5f * (poly_erf((half_size.x - qa.x) * inv_s) + poly_erf((half_size.x + qa.x) * inv_s));
        float gy = 0.5f * (poly_erf((half_size.y - qa.y) * inv_s) + poly_erf((half_size.y + qa.y) * inv_s));
        return clamp(gx * gy, 0.0f, 1.0f);
    }
    float rad = clamp(r, 0.0f, min(half_size.x, half_size.y));
    float2 q = qa - (half_size - float2(rad));
    float2 qp = max(q, float2(0.0f));
    float d = length(qp) + min(max(q.x, q.y), 0.0f) - rad;
    float base = 0.5f * (1.0f - poly_erf(d * inv_s));
    float delta = 3.0f * s * s / (2.0f * max(rad, 1e-3f));
    float arc = 0.6666667f * base + 0.3333333f * (0.5f * (1.0f - poly_erf((d + delta) * inv_s)));
    // One ramp on each axis. A step where the arc begins would show as a line in a wide shadow.
    float2 near_corner = clamp(0.5f + q * (0.5f / s), 0.0f, 1.0f);
    float corner_w = near_corner.x * near_corner.y;
    return clamp(mix(base, arc, corner_w), 0.0f, 1.0f);
}

// How far out a shadow can be seen: half of 1/255 is left of it there. `shadow_reach` in gpu/encode.blood is the same.
static inline float shadow_reach(float blur, float alpha) { return blur * sqrt(0.5f * log(max(alpha * 255.0f, 2.0f))); }

// How far a point is from a box with round corners. With `squircle` they are those of `corner_edge`.
// `squircle_bend` in gpu/abi.blood has the same numbers for what such a box clips.
static inline float sdf_rrect(float2 p, float2 half_size, float r, bool squircle) {
    float min_half = min(half_size.x, half_size.y);
    float rad = min(r, min_half);
    float2 q = abs(p) - half_size;
    if (squircle && rad > 0.25f) return corner_edge(q, rad, smoothstep(min_half * 0.65f, min_half * 0.98f, rad));
    q += rad;
    return length(max(q, 0.0f)) + min(max(q.x, q.y), 0.0f) - rad;
}

// Selects the quadrant corner radius for p from (TL, TR, BR, BL) = (x, y, z, w).
static inline float quad_corner_radius(float2 p, half4 radii) {
    half2 pair = (p.x > 0.0f) ? radii.yz : radii.xw;
    return max(float((p.y > 0.0f) ? pair.y : pair.x), 0.0f);
}

// Smoothly interpolates corner radii across the Gaussian blur scale so asymmetric shadows
// remain C1-continuous across sp.x == 0 and sp.y == 0 (exact r when all four corners match).
static inline float shadow_corner_radius(float2 sp, half4 radii, float sigma) {
    float s = max(sigma * 0.5f, 0.5f);
    float tx = smoothstep(-s, s, sp.x);
    float ty = smoothstep(-s, s, sp.y);
    float top_r = mix(max(float(radii.x), 0.0f), max(float(radii.y), 0.0f), tx);
    float bot_r = mix(max(float(radii.w), 0.0f), max(float(radii.z), 0.0f), tx);
    return mix(top_r, bot_r, ty);
}

// Jimenez interleaved gradient noise against 8-bit banding on color ramps.
static inline float ign_dither(float2 pixel_pos) {
    float n = fract(52.9829189f * fract(dot(pixel_pos, float2(0.06711056f, 0.00583715f))));
    return (n - 0.5f) / 255.0f;
}

// The noise stays within half a step of the 8-bit target, which holds encoded color.
static inline float3 ign_dither_srgb(float2 pixel_pos, float4 premul) {
    return max(premul.rgb + ign_dither(pixel_pos) * premul.a, float3(0.0f));
}

vertex QuadVOut quad_vs(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    device const QuadInst *quads [[buffer(0)]],
    constant FrameUniforms &u    [[buffer(1)]]
) {
    device const QuadInst &q = quads[iid];
    float blur = float(q.shadow.x);
    float dy   = float(q.shadow.y);
    // Only a plain rect casts a shadow: a glass quad keeps its rim light in the shadow lanes.
    float pad  = (q.kind == 0u && blur > 0.01f && float(q.shadow.w) > 0.001f) ? (shadow_reach(blur, float(q.shadow.w)) + abs(dy) + 2.0f) : 1.5f;

    float x0 = q.rect.x - pad;
    float y0 = q.rect.y - pad;
    float x1 = q.rect.x + q.rect.z + pad;
    float y1 = q.rect.y + q.rect.w + pad;

    float2 corners[6] = {
        float2(x0, y0), float2(x1, y0), float2(x0, y1),
        float2(x1, y0), float2(x1, y1), float2(x0, y1)
    };
    float2 pt = corners[vid];
    // Glass and blurs have shaders of their own (glass_mac.inc), and here they cover nothing.
    if (q.kind == 6u || (q.kind == 0u && (q.flags & 16u) != 0u)) pt = float2(x0, y0);
    float2 ndc = to_ndc_pt(pt, u.viewport_pt);
    QuadVOut out;
    out.pos = float4(ndc, 0.0f, 1.0f);
    out.pt = pt;
    out.iid = iid;
    return out;
}

fragment QuadFOut quad_fs(
    QuadVOut in                    [[stage_in]],
    device const QuadInst *quads   [[buffer(0)]],
    constant FrameUniforms &u      [[buffer(1)]],
    device const ClipRect *clips   [[buffer(2)]],
    constant float2 &target_px     [[buffer(4)]]
) {
    device const QuadInst &q = quads[in.iid];
    float2 pt = frag_pt(in.pos, u.viewport_pt, target_px, u.scale);
    float aa = 0.5f / max(u.scale, 1.0f);
    // Per-instance clip: bit 5 (UI_FLAG_CLIP_INDEX) selects clips[flags >> 16] (rounded);
    // otherwise q.clip is an inline AABB where all-zero is none and zero-area hides the quad.
    float clip_cov = 1.0f;
    if ((q.flags & 32u) != 0u) {
        uint cslot = q.flags >> 16u;
        if (cslot >= 16384u) discard_fragment();
        clip_cov = clip_coverage(clips[cslot], pt, aa);
        if (clip_cov <= 0.0005f) discard_fragment();
    } else if (clip_reject(q.clip, pt)) {
        discard_fragment();
    }

    float4 fill = to_target(float4(q.fill));
    float4 ink2 = to_target(float4(q.second_ink));
    float2 center = q.rect.xy + q.rect.zw * 0.5f;
    float2 half_sz = q.rect.zw * 0.5f;
    float2 p = pt - center;
    float rad = quad_corner_radius(p, q.radii);
    float max_rad = max(max(float(q.radii.x), float(q.radii.y)), max(float(q.radii.z), float(q.radii.w)));
    bool squircle = (q.flags & 1u) != 0u;

    float d = sdf_rrect(p, half_sz, rad, squircle);
    // Sharp axis-aligned rectangles (panes, 1px hairlines, scrims) use direct half-open corner
    // bounds against `pt` (avoiding `center +/- half_sz` rounding drift) so adjacent quads share
    // an exact boundary with zero 1px gaps or double-blended seams.
    float fill_cov = (max_rad <= 0.01f)
        ? ((pt.x >= q.rect.x && pt.x < q.rect.x + q.rect.z &&
            pt.y >= q.rect.y && pt.y < q.rect.y + q.rect.w) ? 1.0f : 0.0f)
        : clamp(0.5f - d / (2.0f * aa), 0.0f, 1.0f);

    // Radial Gaussian glow (kind 4): rect = center/half-extents, fill = peak color, shadow.x = sigma.
    if (q.kind == 4u) {
        float2 ur = p / max(half_sz, float2(1e-4f));
        float d2 = dot(ur, ur);
        if (d2 >= 1.0f) discard_fragment();
        float s0 = float(q.shadow.x);
        float sigma = (s0 > 0.01f) ? s0 : 0.45f;
        float k = 0.5f / (sigma * sigma);
        float edge = exp(-k);
        float fall = clamp((exp(-k * d2) - edge) / max(1.0f - edge, 1e-5f), 0.0f, 1.0f) * (1.0f - d2);
        float4 out_col = fill * (fall * clip_cov);
        if (out_col.a <= 0.0005f) discard_fragment();
        out_col.rgb = ign_dither_srgb(in.pos.xy, out_col);
        return quad_over(out_col);
    }

    // Glass (kind 2 a surface, kind 3 a pill). border: rim width, glow spread, glow strength;
    // shadow: rim sheen, corner catch-light, top-down wash; second_ink: the rim's light.
    if (q.kind == 2u || q.kind == 3u) {
        if (fill_cov <= 0.0005f) discard_fragment();
        float inset = max(-d, 0.0f);
        float bw = max(float(q.border.x), 0.5f);
        float glow_spread = max(float(q.border.y), 1.0f);
        float glow_str = float(q.border.z);
        float top_sheen = float(q.shadow.x);
        float corner_boost = float(q.shadow.y);
        float wash = float(q.shadow.z);

        // A C-infinity smooth two-sided outward normal inside the rounded rect (max_rad prevents midline steps on asymmetric radii).
        float2 k = min(float2(max(max_rad * 1.25f, 12.0f)), max(half_sz * 0.85f, float2(2.0f)));
        float2 d_pos = max(half_sz - p, float2(0.0f));
        float2 d_neg = max(half_sz + p, float2(0.0f));
        float2 raw_n = exp(-d_pos / k) - exp(-d_neg / k);
        float2 n = raw_n / sqrt(dot(raw_n, raw_n) + 0.015f);
        float top_light = clamp(-n.y, 0.0f, 1.0f);
        float bot_bounce = clamp(n.y, 0.0f, 1.0f);
        float diag_tl = pow(clamp(dot(n, normalize(float2(-0.65f, -0.76f))), 0.0f, 1.0f), 2.1f);
        float diag_br = pow(clamp(dot(n, normalize(float2(0.65f, 0.76f))), 0.0f, 1.0f), 2.4f);

        // The highlight takes the rim's hue at full brightness: white when the rim is neutral.
        float3 hi_tint = float3(1.0f);
        if (float(q.second_ink.w) > 0.0005f) {
            float3 unpre = clamp(ink2.rgb / max(float(q.second_ink.w), 0.0005f), float3(0.0f), float3(1.0f));
            float mx = max(max(unpre.r, unpre.g), max(unpre.b, 0.001f));
            hi_tint = unpre / mx;
        }

        float4 out_col = fill * fill_cov;
        if (wash > 0.0005f) {
            // Cap the e-fold in points so a tall sheet is lit no deeper than a button.
            float wash_span = min(max(q.rect.w, 1.0f) / 5.2f, 6.0f);
            float sheen = exp(-max(pt.y - q.rect.y, 0.0f) / wash_span) * wash * fill_cov;
            out_col.rgb += hi_tint * sheen;
            out_col.a = clamp(out_col.a + sheen * 0.4f, 0.0f, 1.0f);
        }
        if (glow_str > 0.0005f) {
            float fresnel = exp(-inset / (glow_spread * 0.36f)) * fill_cov;
            float dir_w = (q.kind == 3u)
                ? (0.45f + 0.65f * top_light)
                : (0.72f + 0.28f * top_light + 0.14f * bot_bounce + corner_boost * (0.25f * diag_tl + 0.18f * diag_br));
            float g_amt = fresnel * glow_str * dir_w;
            float4 gc = float4(hi_tint * g_amt, clamp(g_amt * 0.82f, 0.0f, 0.88f));
            out_col = gc + out_col * (1.0f - gc.a);
        }
        float inner_cov = clamp(0.5f - (d + bw) / (2.0f * aa), 0.0f, 1.0f);
        float ring = clamp(fill_cov - inner_cov, 0.0f, 1.0f);
        if (ring > 0.0005f && float(q.second_ink.w) > 0.0005f) {
            float rim_w = (q.kind == 3u)
                ? (0.30f + 0.85f * top_light)
                : (0.45f + 0.55f * top_light + 0.25f * bot_bounce + top_sheen * (0.35f * diag_tl + 0.22f * diag_br));
            float4 bc = ink2 * (ring * rim_w);
            // Optional chromatic prism dispersion packed in border.w when QUAD_FROST (bit 4) is unset.
            if ((q.flags & 16u) == 0u && float(q.border.w) > 0.0005f) {
                float prism = float(q.border.w) * ring * (0.35f + 0.65f * (diag_tl + diag_br));
                float3 disp = float3(clamp(-n.x, 0.0f, 1.0f), clamp(abs(n.y), 0.0f, 1.0f) * 0.5f, clamp(n.x, 0.0f, 1.0f));
                bc.rgb += disp * (prism * 0.35f);
            }
            out_col = bc + out_col * (1.0f - clamp(bc.a, 0.0f, 1.0f));
        }
        out_col *= clip_cov;
        if (out_col.a <= 0.0005f) discard_fragment();
        out_col.rgb = ign_dither_srgb(in.pos.xy, out_col);
        return quad_over(out_col);
    }

    // Rounded 2-stop linear gradient (kind 5): fill -> second_ink, shadow.x > 0.5 vertical,
    // border.x + shadow.y optional inner rim.
    if (q.kind == 5u) {
        if (fill_cov <= 0.0005f) discard_fragment();
        // A dotted surface: 1.6 pt dots every 18 pt, none within 5 pt of the right and the bottom.
        if (float(q.shadow.z) > 0.5f) {
            float2 at = pt - q.rect.xy;
            float2 dot_c = floor(at / 18.0f) * 18.0f + 9.0f;
            if (any(dot_c > q.rect.zw - 5.0f)) discard_fragment();
            float cov = clamp(0.5f - (length(at - dot_c) - 0.8f) / (2.0f * aa), 0.0f, 1.0f) * clip_cov;
            if (cov <= 0.0005f) discard_fragment();
            return quad_over(fill * cov);
        }
        float t = (float(q.shadow.x) > 0.5f)
            ? clamp((pt.y - q.rect.y) / max(q.rect.w, 1.0f), 0.0f, 1.0f)
            : clamp((pt.x - q.rect.x) / max(q.rect.z, 1.0f), 0.0f, 1.0f);
        float4 grad = mix(fill, ink2, t);
        float bw = float(q.border.x);
        float rim_a = float(q.shadow.y);
        float ra = 0.0f;
        if (bw > 0.01f && rim_a > 0.001f) {
            float inner_cov = clamp(0.5f - (d + bw) / (2.0f * aa), 0.0f, 1.0f);
            float ring = clamp(fill_cov - inner_cov, 0.0f, 1.0f);
            ra = clamp(rim_a * ring, 0.0f, 1.0f);
        }
        float4 out_col = float4(ra, ra, ra, ra) + grad * max(fill_cov - ra, 0.0f);
        out_col *= clip_cov;
        if (out_col.a <= 0.0005f) discard_fragment();
        out_col.rgb = ign_dither_srgb(in.pos.xy, out_col);
        return quad_over(out_col);
    }

    // 1. Wallace analytical Gaussian box shadow (exterior only; box covers its own shadow).
    float4 out_col = float4(0.0f);
    float blur = float(q.shadow.x);
    float sh_alpha = float(q.shadow.w);
    bool has_shadow = blur > 0.01f && sh_alpha > 0.001f && fill_cov < 1.0f;
    if (has_shadow) {
        float2 sp = p - float2(0.0f, float(q.shadow.y));
        float sh = shadow_rounded_box(sp, half_sz, shadow_corner_radius(sp, q.radii, blur), blur, max_rad <= 0.01f) * sh_alpha;
        // Premultiplied black shadow.
        out_col = float4(0.0f, 0.0f, 0.0f, sh);
    }

    // 2. Partition the shared outer SDF coverage between border ring, interior fill, and exterior
    //    shadow so outer AA is never double-counted and translucent fills stay unshadowed.
    float4 bc = float4(0.0f);
    float bw = float(q.border.x);
    if (bw > 0.01f && float(q.second_ink.w) > 0.001f) {
        float inner_d = d + bw;
        float inner_cov = clamp(0.5f - inner_d / (2.0f * aa), 0.0f, 1.0f);
        float ring = clamp(fill_cov - inner_cov, 0.0f, 1.0f);
        bc = ink2 * ring;
    }
    float4 quad_col = bc + fill * max(fill_cov - bc.a, 0.0f);
    out_col = quad_col + out_col * (1.0f - fill_cov);

    out_col *= clip_cov;
    if (out_col.a <= 0.0005f) discard_fragment();
    // A constant fill has no ramp to band; dither only where the shadow ramp is visible.
    if (has_shadow) {
        out_col.rgb = ign_dither_srgb(in.pos.xy, out_col);
    }
    return quad_over(out_col);
}

static inline float cross2(float2 a, float2 b) { return a.x * b.y - a.y * b.x; }

static inline float tri_edge_cov(float d, float2 e, float sgn, float aa, bool sharp) {
    if (!sharp) return clamp(0.5f + d / (2.0f * aa), 0.0f, 1.0f);
    float2 dir = e * sgn;
    bool tl = (dir.y < 0.0f) || (dir.y == 0.0f && dir.x > 0.0f);
    return (d > 0.0f || (d == 0.0f && tl)) ? 1.0f : 0.0f;
}

// One 64-byte Gouraud-shaded triangle over its padded bounding quad for analytical edge AA.
vertex QuadVOut tri_vs(
    uint vid [[vertex_id]], uint iid [[instance_id]],
    device const TriInst *tris [[buffer(0)]], constant FrameUniforms &u [[buffer(1)]]
) {
    device const TriInst &t = tris[iid];
    float2 lo = min(t.a, min(t.b, t.c)) - 1.5f, hi = max(t.a, max(t.b, t.c)) + 1.5f;
    float2 c[6] = { { lo.x, lo.y }, { hi.x, lo.y }, { lo.x, hi.y }, { hi.x, lo.y }, { hi.x, hi.y }, { lo.x, hi.y } };
    float2 pt = c[vid];
    float2 ndc = to_ndc_pt(pt, u.viewport_pt);
    return QuadVOut { float4(ndc, 0.0f, 1.0f), pt, iid };
}

fragment float4 tri_fs(
    QuadVOut in                  [[stage_in]],
    device const TriInst *tris   [[buffer(0)]],
    constant FrameUniforms &u    [[buffer(1)]],
    device const ClipRect *clips [[buffer(2)]],
    constant float2 &target_px   [[buffer(4)]]
) {
    device const TriInst &t = tris[in.iid];
    float2 pt = frag_pt(in.pos, u.viewport_pt, target_px, u.scale);
    float aa = 0.5f / max(u.scale, 1.0f);
    float clip_cov = 1.0f;
    uint cix = t.meta.x;
    if (cix != 0xFFFFFFFFu && cix < 16384u) {
        clip_cov = clip_coverage(clips[cix], pt, aa);
        if (clip_cov <= 0.0005f) discard_fragment();
    }
    float2 e0 = t.b - t.a, e1 = t.c - t.b, e2 = t.a - t.c;
    float area2 = cross2(e0, t.c - t.a);
    if (abs(area2) < 1e-5f) discard_fragment();
    float sgn = area2 >= 0.0f ? 1.0f : -1.0f;
    uint fl = t.meta.y;
    float c0 = tri_edge_cov(sgn * cross2(e0, pt - t.a) / max(length(e0), 1e-5f), e0, sgn, aa, (fl & 8u) != 0u);
    float c1 = tri_edge_cov(sgn * cross2(e1, pt - t.b) / max(length(e1), 1e-5f), e1, sgn, aa, (fl & 16u) != 0u);
    float c2 = tri_edge_cov(sgn * cross2(e2, pt - t.c) / max(length(e2), 1e-5f), e2, sgn, aa, (fl & 32u) != 0u);
    float cov = min(c0, min(c1, c2)) * clip_cov;
    if (cov <= 0.0005f) discard_fragment();
    float wa = cross2(e1, pt - t.b) / area2;
    float wc = cross2(e0, pt - t.a) / area2;
    float3 w = max(float3(wa, 1.0f - wa - wc, wc), float3(0.0f));
    w /= max(w.x + w.y + w.z, 1e-6f);
    float4 col = (to_target(float4(t.ink_a)) * w.x + to_target(float4(t.ink_b)) * w.y + to_target(float4(t.ink_c)) * w.z) * cov;
    if (col.a <= 0.0005f) discard_fragment();
    if (!(all(t.ink_a == t.ink_b) && all(t.ink_a == t.ink_c))) {
        col.rgb = ign_dither_srgb(in.pos.xy, col);
    }
    return col;
}

vertex GlyphVOut glyph_vs(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    device const GlyphInst *glyphs [[buffer(0)]],
    constant FrameUniforms &u      [[buffer(1)]],
    constant float2 &proj_px       [[buffer(4)]]
) {
    device const GlyphInst &g = glyphs[iid];
    // Text at rest and every icon sit on whole pixels, where px0 is g.pos and frac and grow are
    // zero. A run in motion (TextRun.shift) sits between pixels: its quad stays on the grid, a
    // pixel wider and taller, and glyph_fs moves the coverage by frac inside it.
    float2 px0 = floor(g.pos);
    float2 frac = g.pos - px0;
    float2 grow = ceil(frac);
    float2 sz  = float2(g.size);
    float2 uv0 = float2(g.uv_pos);
    float2 uvs = float2(g.uv_size);

    float2 offs[6] = {
        float2(0.0f, 0.0f), float2(1.0f, 0.0f), float2(0.0f, 1.0f),
        float2(1.0f, 0.0f), float2(1.0f, 1.0f), float2(0.0f, 1.0f)
    };
    float2 o = offs[vid];
    float2 px = px0 + o * sz + o * grow;
    float2 pt = px / max(u.scale, 1e-4f);
    // Project pixel-snapped glyph and icon quads against proj_px (target_px across ordinary
    // rounding mismatches, or viewport_pt * scale on capped/divergent axes) so nearest-sampled
    // glyph texels stay 1:1 and icons avoid 1-2 px rounding stretch.
    float2 ndc = to_ndc_pt(px, proj_px);
    GlyphVOut out;
    out.pos = float4(ndc, 0.0f, 1.0f);
    out.uv = uv0 + o * uvs + o * grow * (uvs / max(sz, float2(1e-4f)));
    out.pt = pt;
    out.cell = o * sz + o * grow;
    out.color = g.color;
    out.clip_ix = g.clip_ix;
    out.frac = frac;
    out.size = sz;
    out.uv_rect = float4(uv0, uvs);
    return out;
}

// Sample a glyph strictly inside its own [uv0, uv0 + uvs) texel rectangle, including fractional
// motion taps when presentation scaling makes one screen pixel span multiple atlas texels.
static inline float4 sample_glyph_atlas(texture2d<float> tex, GlyphVOut in) {
    constexpr sampler s(mag_filter::nearest, min_filter::nearest, address::clamp_to_edge);
    float2 half_texel = 0.5f / float2(tex.get_width(), tex.get_height());
    float2 uv_min = in.uv_rect.xy + half_texel;
    float2 uv_max = max(uv_min, in.uv_rect.xy + in.uv_rect.zw - half_texel);
    if (in.frac.x <= 0.0f && in.frac.y <= 0.0f) {
        return tex.sample(s, clamp(in.uv, uv_min, uv_max));
    }
    float2 uv_step = in.uv_rect.zw / max(in.size, float2(1e-4f));
    float2 here = float2(in.cell < in.size);
    float2 back = step(float2(1.0f), in.cell);
    float4 c00 = (here.x * here.y > 0.0f)
        ? tex.sample(s, clamp(in.uv, uv_min, uv_max)) : float4(0.0f);
    float4 c10 = (in.frac.x > 0.0f && back.x * here.y > 0.0f)
        ? tex.sample(s, clamp(in.uv - float2(uv_step.x, 0.0f), uv_min, uv_max)) : float4(0.0f);
    float4 c01 = (in.frac.y > 0.0f && here.x * back.y > 0.0f)
        ? tex.sample(s, clamp(in.uv - float2(0.0f, uv_step.y), uv_min, uv_max)) : float4(0.0f);
    float4 c11 = (in.frac.x > 0.0f && in.frac.y > 0.0f && back.x * back.y > 0.0f)
        ? tex.sample(s, clamp(in.uv - uv_step, uv_min, uv_max)) : float4(0.0f);
    return mix(mix(c00, c10, in.frac.x), mix(c01, c11, in.frac.x), in.frac.y);
}

fragment float4 glyph_fs(
    GlyphVOut in                  [[stage_in]],
    constant FrameUniforms &u     [[buffer(1)]],
    texture2d<float> atlas        [[texture(0)]],
    device const ClipRect *clips  [[buffer(2)]],
    constant float2 &target_px    [[buffer(4)]]
) {
    float coverage_scale = 1.0f;
    // Bits 0..15 select one of MAX_CLIPS (0xFFFF = none); bits 16..29 carry a 14-bit vertical
    // edge feather in 1/64 pt.
    uint slot = in.clip_ix & 0xFFFFu;
    if (slot < 16384u) {
        float2 pt = frag_pt(in.pos, u.viewport_pt, target_px, u.scale);
        ClipRect cr = clips[slot];
        float aa = 0.5f / max(u.scale, 1.0f);
        float cc = clip_coverage(cr, pt, aa);
        if (cc <= 0.0005f) discard_fragment();
        coverage_scale = cc;
        float4 box = cr.rect;
        uint feather = (in.clip_ix >> 16) & 0x3FFFu;
        if (feather != 0u) {
            float edge = min(pt.y - box.y, box.y + box.w - pt.y);
            coverage_scale *= saturate(edge * (64.0f / float(feather)));
        }
    }
    float cov = sample_glyph_atlas(atlas, in).r;
    if (cov <= 0.002f) discard_fragment();
    // Encoded blending gives the stem weight Core Graphics has, so coverage needs no correction.
    float4 ink = in.clip_ix >> 30u == 3u ? vibrant_ink(in.color) : to_target(float4(in.color));
    return ink * (cov * coverage_scale);
}

// One color-glyph instance (e.g. AppleColorEmoji) from the sRGB-premultiplied BGRA8 color-glyph
// atlas or a dedicated oversized BGRA8 glyph texture, sharing glyph_vs, clip/feather handling,
// and fractional-pixel motion with glyph_fs while preserving the glyph's own colors scaled by
// the run's opacity (in.color.a).
fragment float4 color_glyph_fs(
    GlyphVOut in                  [[stage_in]],
    constant FrameUniforms &u     [[buffer(1)]],
    texture2d<float> color_atlas  [[texture(0)]],
    device const ClipRect *clips  [[buffer(2)]],
    constant float2 &target_px    [[buffer(4)]]
) {
    float clip_cov = 1.0f;
    uint slot = in.clip_ix & 0xFFFFu;
    if (slot < 16384u) {
        float2 pt = frag_pt(in.pos, u.viewport_pt, target_px, u.scale);
        ClipRect cr = clips[slot];
        float aa = 0.5f / max(u.scale, 1.0f);
        float cc = clip_coverage(cr, pt, aa);
        if (cc <= 0.0005f) discard_fragment();
        clip_cov = cc;
        float4 box = cr.rect;
        uint feather = (in.clip_ix >> 16) & 0x3FFFu;
        if (feather != 0u) {
            float edge = min(pt.y - box.y, box.y + box.w - pt.y);
            clip_cov *= saturate(edge * (64.0f / float(feather)));
            if (clip_cov <= 0.0005f) discard_fragment();
        }
    }
    float4 tex = sample_glyph_atlas(color_atlas, in);
    if (tex.a <= 0.002f) discard_fragment();
    float alpha = saturate(float(in.color.a));
    float scale = alpha * clip_cov;
    if (tex.a * scale <= 0.002f) discard_fragment();
    return float4(min(tex.rgb, float3(tex.a)), tex.a) * scale;
}

// One icon instance from the BGRA8 icon atlas (sRGB-premultiplied, sampled unorm so bilinear
// filtering never applies sRGB decode to c_srgb * alpha), positioned by glyph_vs: positive color.a
// tints an alpha-mask symbol; negative color.a scales a full-color
// icon's opacity by -color.a; zero draws the texel at full opacity. Without a tint, a color.r of 1 says that the
// texels are Display P3.
fragment float4 icon_fs(
    GlyphVOut in                  [[stage_in]],
    constant FrameUniforms &u     [[buffer(1)]],
    texture2d<float> icon_atlas   [[texture(0)]],
    device const ClipRect *clips  [[buffer(2)]],
    constant float2 &target_px    [[buffer(4)]]
) {
    float clip_cov = 1.0f;
    // Bit 30 marks vibrant ink. Without a clip every bit is set, or all of the lower half.
    bool vibrant = in.clip_ix >> 30u == 1u;
    uint slot = vibrant ? in.clip_ix & 0xFFFFu : in.clip_ix;
    if (slot < 16384u) {
        float aa = 0.5f / max(u.scale, 1.0f);
        clip_cov = clip_coverage(clips[slot], frag_pt(in.pos, u.viewport_pt, target_px, u.scale), aa);
        if (clip_cov <= 0.0005f) discard_fragment();
    }
    constexpr sampler s(mag_filter::linear, min_filter::linear, address::clamp_to_edge);
    float4 tex = icon_atlas.sample(s, in.uv);
    if (tex.a <= 0.002f) discard_fragment();
    float4 tint = float4(in.color);
    if (tint.a > 0.001f) {
        return (vibrant ? vibrant_ink(in.color) : to_target(tint)) * (tex.a * clip_cov);
    }
    float op = tint.a < -0.001f ? -tint.a : 1.0f;
    float4 c = float4(min(tex.rgb, float3(tex.a)), tex.a);
    if (tint.r > 0.5f) {
        float3 e = c.rgb / c.a;
        c = p3_to_target(float4(float3(txb_srgb_decode(e.r), txb_srgb_decode(e.g), txb_srgb_decode(e.b)) * c.a, c.a));
    }
    return c * (op * clip_cov);
}

// One stroke instance covers its curve's bounding box plus a point of feather; the fragment shader
// keeps only what lies within half_width of the centre line and inside the arc window.
vertex StrokeVOut stroke_vs(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    device const StrokeInst *strokes [[buffer(0)]],
    constant FrameUniforms &u      [[buffer(1)]]
) {
    device const StrokeInst &s = strokes[iid];
    float pad = float(s.end_w.z) + 2.0f;
    float2 lo;
    float2 hi;
    if (s.meta.w == 2u) {
        float2 c = s.ctrl.xy;
        float r = float(s.end_w.x) + pad;
        lo = c - r;
        hi = c + r;
    } else {
        float2 p0 = s.ctrl.xy;
        float2 p1 = s.ctrl.zw;
        float2 p2 = s.end_w.xy;
        lo = min(p0, min(p1, p2)) - pad;
        hi = max(p0, max(p1, p2)) + pad;
    }
    float2 corners[6] = {
        float2(lo.x, lo.y), float2(hi.x, lo.y), float2(lo.x, hi.y),
        float2(hi.x, lo.y), float2(hi.x, hi.y), float2(lo.x, hi.y)
    };
    float2 pt = corners[vid];
    float2 ndc = to_ndc_pt(pt, u.viewport_pt);
    StrokeVOut out;
    out.pos = float4(ndc, 0.0f, 1.0f);
    out.pt = pt;
    out.iid = iid;
    return out;
}

static inline float2 bezier_at(float2 p0, float2 p1, float2 p2, float t) {
    float m = 1.0f - t;
    return m * m * p0 + 2.0f * m * t * p1 + t * t * p2;
}

// The t on a quadratic Bézier nearest p, by five Newton steps from the midpoint.
static inline float bezier_t(float2 p, float2 p0, float2 p1, float2 p2) {
    float t = 0.5f;
    for (int i = 0; i < 5; i++) {
        float u = 1.0f - t;
        float2 b = bezier_at(p0, p1, p2, t);
        float2 db = 2.0f * u * (p1 - p0) + 2.0f * t * (p2 - p1);
        t = clamp(t - dot(b - p, db) / (dot(db, db) + 1e-5f), 0.0f, 1.0f);
    }
    return t;
}

// Antiderivative of sqrt(u^2 + d2) for exact quadratic Bézier arc length (factor of 2 cancels).
static inline float bezier_speed_int(float u, float d2, float eps) {
    float r = sqrt(u * u + d2);
    float lt = (d2 > eps) ? (d2 * sign(u) * log(max((abs(u) + r) / sqrt(d2), 1.0f))) : 0.0f;
    return 0.5f * (u * r + lt);
}

// Half-arc-length integral int_0^t |a + x*b| dx where a = p1 - p0, b = p0 - 2*p1 + p2.
static inline float bezier_arc_len(float2 a, float2 b, float t) {
    float c2 = dot(a, a);
    float a2 = dot(b, b);
    if (a2 <= 1e-4f * c2) return t * length(a + (0.5f * t) * b);
    float sa = sqrt(a2);
    float u0 = dot(a, b) / sa;
    float u1 = u0 + sa * t;
    float d2 = max(c2 - u0 * u0, 0.0f);
    float eps = 1e-10f * max(c2, a2);
    return max((bezier_speed_int(u1, d2, eps) - bezier_speed_int(u0, d2, eps)) / sa, 0.0f);
}

// Safeguarded Newton inversion of normalized arc length target in (0, 1) to parameter t.
static inline float bezier_t_for_s(float2 a, float2 b, float total, float target) {
    if (target <= 0.0f || target >= 1.0f || total <= 1e-6f) return target;
    float goal = target * total;
    float lo = 0.0f;
    float hi = 1.0f;
    float t = target;
    for (int i = 0; i < 6; i++) {
        float err = bezier_arc_len(a, b, t) - goal;
        if (abs(err) <= 1e-5f * total) return t;
        if (err < 0.0f) { lo = t; } else { hi = t; }
        float spd = length(a + t * b);
        float cand = (spd > 1e-5f) ? (t - err / spd) : (0.5f * (lo + hi));
        t = (cand > lo && cand < hi) ? cand : (0.5f * (lo + hi));
    }
    return t;
}

fragment float4 stroke_fs(
    StrokeVOut in                    [[stage_in]],
    device const StrokeInst *strokes [[buffer(0)]],
    constant FrameUniforms &u        [[buffer(1)]],
    device const ClipRect *clips     [[buffer(2)]],
    constant float2 &target_px       [[buffer(4)]]
) {
    device const StrokeInst &s = strokes[in.iid];
    float aa = 0.75f / max(u.scale, 1.0f);
    float clip_cov = 1.0f;
    uint cix = s.meta.x;
    float2 pt = frag_pt(in.pos, u.viewport_pt, target_px, u.scale);
    if (cix != 0xFFFFFFFFu && cix < 16384u) {
        clip_cov = clip_coverage(clips[cix], pt, 0.5f / max(u.scale, 1.0f));
        if (clip_cov <= 0.0005f) discard_fragment();
    }
    float hw = float(s.end_w.z);
    float len = float(s.end_w.w);
    float2 p = pt;
    float s0 = float(s.arc.x);
    float s1 = float(s.arc.y);
    float feather = float(s.arc.z);
    float period = float(s.arc.w);
    bool dashed = (s.meta.z & 16u) != 0u && period > 0.01f;
    bool is_arc = (s.meta.w == 2u);
    float d;
    float t;
    if (is_arc) {
        // Where p falls along the swept angle, as a fraction of the sweep. Wrapping forward into
        // [0, 2*pi), or back into (-2*pi, 0] when the sweep runs the other way, keeps a sweep past
        // 180 degrees whole: rounding to the nearest full turn folds anything wider than a half
        // circle back on itself and cuts its far side off.
        float2 c = s.ctrl.xy;
        float2 v = p - c;
        d = abs(length(v) - float(s.end_w.x));
        float a0 = s.ctrl.z;
        float sweep = s.ctrl.w - a0;
        float ang = (dot(v, v) < 1e-12f) ? a0 : atan2(v.y, v.x);
        float rel = fmod(ang - a0, 6.2831853f);
        if (sweep >= 0.0f) {
            if (rel < 0.0f) rel += 6.2831853f;
        } else if (rel > 0.0f) {
            rel -= 6.2831853f;
        }
        t = (sweep == 0.0f) ? 0.0f : rel / sweep;
    } else {
        float2 p0 = s.ctrl.xy;
        float2 p1 = s.ctrl.zw;
        float2 p2 = s.end_w.xy;
        t = bezier_t(p, p0, p1, p2);
        d = length(p - bezier_at(p0, p1, p2, t));
    }
    bool use_arc_len = false;
    float2 ba = float2(0.0f);
    float2 bb = float2(0.0f);
    float bez_total = 0.0f;
    float t_raw = t;
    if (!is_arc && (s0 > 0.0f || s1 < 1.0f || feather > 0.01f || dashed)) {
        float2 p0 = s.ctrl.xy;
        float2 p1 = s.ctrl.zw;
        float2 p2 = s.end_w.xy;
        ba = p1 - p0;
        bb = p0 - 2.0f * p1 + p2;
        if (dot(bb, bb) > 1e-4f * dot(ba, ba)) {
            bez_total = bezier_arc_len(ba, bb, 1.0f);
            if (bez_total > 1e-6f) {
                use_arc_len = true;
                t = (t_raw <= 0.0f) ? 0.0f : ((t_raw >= 1.0f) ? 1.0f : clamp(bezier_arc_len(ba, bb, t_raw) / bez_total, 0.0f, 1.0f));
            }
        }
    }
    // A round cap is a disc of the half width at each end of the visible window, so its distance
    // folds in before the window discards anything: a sliced line and a ring alike keep a clean
    // round end instead of a butt cut, and only the ends the window actually shows get a cap.
    if ((s.meta.z & 1u) != 0u) {
        float2 e0;
        float2 e1;
        if (is_arc) {
            float2 c = s.ctrl.xy;
            float r = float(s.end_w.x);
            float a0 = s.ctrl.z;
            float sweep = s.ctrl.w - a0;
            e0 = c + r * float2(cos(a0 + sweep * s0), sin(a0 + sweep * s0));
            e1 = c + r * float2(cos(a0 + sweep * s1), sin(a0 + sweep * s1));
        } else {
            float2 p0 = s.ctrl.xy;
            float2 p1 = s.ctrl.zw;
            float2 p2 = s.end_w.xy;
            float t0 = use_arc_len ? bezier_t_for_s(ba, bb, bez_total, s0) : s0;
            float t1 = use_arc_len ? bezier_t_for_s(ba, bb, bez_total, s1) : s1;
            e0 = bezier_at(p0, p1, p2, t0);
            e1 = bezier_at(p0, p1, p2, t1);
        }
        float d0 = length(p - e0);
        float d1 = length(p - e1);
        float cap_d = min(d0, d1);
        if (t < s0 || t > s1) {
            if (cap_d > hw + aa) discard_fragment();
            d = cap_d;
            t = (d0 <= d1) ? s0 : s1;
        } else {
            d = min(d, cap_d);
        }
    } else {
        if (t < s0 || t > s1) discard_fragment();
        if (!is_arc) {
            float2 p0 = s.ctrl.xy;
            float2 p1 = s.ctrl.zw;
            float2 p2 = s.end_w.xy;
            if (s0 <= 0.0f && t_raw <= 0.0f) {
                float2 tg0 = p1 - p0;
                if (dot(tg0, tg0) < 1e-8f) tg0 = p2 - p0;
                if (dot(p - p0, tg0) < 0.0f) discard_fragment();
            }
            if (s1 >= 1.0f && t_raw >= 1.0f) {
                float2 tg1 = p2 - p1;
                if (dot(tg1, tg1) < 1e-8f) tg1 = p2 - p0;
                if (dot(p - p2, tg1) > 0.0f) discard_fragment();
            }
        }
    }
    float cov = clamp((hw + 0.5f * aa - d) / max(aa, 1e-4f), 0.0f, 1.0f) * clip_cov;
    if (cov <= 0.002f) discard_fragment();
    float fade = 1.0f;
    if (feather > 0.01f) {
        float span = max(len * u.scale, 1e-3f);
        fade = clamp((t - s0) * span / feather, 0.0f, 1.0f);
        fade = fade * fade;
    }
    if (dashed) {
        float duty = float(s.meta.y) / 255.0f;
        if (fract(t * len / period) > duty) discard_fragment();
    }
    float4 ink = to_target(float4(s.ink));
    float a = ink.a * cov * fade;
    if (a <= 0.0005f) discard_fragment();
    float4 out_col = float4(ink.rgb * cov * fade, a);
    if (feather > 0.01f) {
        out_col.rgb = ign_dither_srgb(in.pos.xy, out_col);
    }
    return out_col;
}

// Where a point of the unit square lands when the square is laid between four corners: the homography that takes it
// there, with its weight as z. The weight is 1 everywhere unless the picture is tilted.
static inline float3 between_corners(float2 o, float2 c0, float2 c1, float2 c2, float2 c3) {
    float2 a = c1 - c2, b = c3 - c2, s = c0 - c1 + c2 - c3;
    float det = a.x * b.y - b.x * a.y;
    float2 gh = abs(det) > 1e-6f ? float2(s.x * b.y - b.x * s.y, a.x * s.y - s.x * a.y) / det : float2(0.0f);
    float w = 1.0f + gh.x * o.x + gh.y * o.y;
    float2 p = (c1 - c0 + gh.x * c1) * o.x + (c3 - c0 + gh.y * c3) * o.y + c0;
    return float3(p / w, w);
}
// Two fractions of 32512 steps in the bits of a float, x above y.
static inline float2 corner_of_bits(float bits) {
    uint n = as_type<uint>(bits);
    return float2(float(n >> 16u), float(n & 0xFFFFu)) / 32512.0f;
}

// How much of a pixel is in the part of a laid image that is kept (`keep_code` in gpu/abi.blood).
static inline float kept_cov(float code, float2 uv, float2 width) {
    float a = abs(code);
    if (a < 0.5f) return 1.0f;
    bool lies = a > 2.5f;
    float beyond = (lies ? uv.y - (a - 3.0f) : uv.x - (a - 1.0f)) / max(lies ? width.y : width.x, 1e-6f);
    return saturate(0.5f - (code > 0.0f ? beyond : -beyond));
}

// One image instance is its rect as two triangles, its texture coordinates spread across it. Bit 6 of the flags lays
// it between four corners of that rect.
vertex ImageVOut image_vs(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    device const ImageInst *images [[buffer(0)]],
    constant FrameUniforms &u      [[buffer(1)]]
) {
    device const ImageInst &m = images[iid];
    float2 offs[6] = {
        float2(0.0f, 0.0f), float2(1.0f, 0.0f), float2(0.0f, 1.0f),
        float2(1.0f, 0.0f), float2(1.0f, 1.0f), float2(0.0f, 1.0f)
    };
    float2 o = offs[vid];
    bool is_laid = (m.flags & 64u) != 0u;
    float3 at = is_laid
        ? between_corners(o, corner_of_bits(m.uv.x), corner_of_bits(m.uv.y), corner_of_bits(m.uv.z), corner_of_bits(m.uv.w))
        : float3(o, 1.0f);
    float2 pt = m.rect.xy + at.xy * m.rect.zw;
    float2 ndc = to_ndc_pt(pt, u.viewport_pt);
    ImageVOut out;
    out.pos = float4(ndc * at.z, 0.0f, at.z);
    out.pt = pt;
    out.uv = is_laid ? o : mix(m.uv.xy, m.uv.zw, o);
    out.iid = iid;
    return out;
}

// The texture holds sRGB texels the sampler reads back linear, straight alpha unless bit 0 of
// `texels` says an external texture's are premultiplied already: premultiply, then tint. Bit 1 says that they are
// Display P3, which has the curve of sRGB. Bit 2 is for the frames of an app in a pane that shows wide color: they are
// what a target holds, and go on as they are.
fragment float4 image_fs(
    ImageVOut in                   [[stage_in]],
    device const ImageInst *images [[buffer(0)]],
    constant uint &texels          [[buffer(1)]],
    device const ClipRect *clips   [[buffer(2)]],
    constant FrameUniforms &u      [[buffer(3)]],
    constant float2 &target_px     [[buffer(4)]],
    texture2d<float> tex           [[texture(0)]]
) {
    device const ImageInst &m = images[in.iid];
    float4 tint = float4(m.tint);
    // Between corners, the first two numbers are how round the image is. An ellipse keeps them round in perspective.
    float2 round = (m.flags & 64u) != 0u ? tint.xy : float2(0.0f);
    float2 beyond = max(abs(in.uv - 0.5f) - (0.5f - round), 0.0f) / max(round, 1e-4f);
    float rim = length(beyond) - 1.0f;
    float rim_cov = round.x > 0.0f && round.y > 0.0f ? saturate(0.5f - rim / max(fwidth(rim), 1e-5f)) : 1.0f;
    float2 uv_width = fwidth(in.uv);
    if ((m.flags & 64u) != 0u) {
        rim_cov *= kept_cov(tint.z, in.uv, uv_width);
        tint = float4(tint.a);
    }
    float clip_cov = 1.0f;
    float2 pt = frag_pt(in.pos, u.viewport_pt, target_px, u.scale);
    if ((m.flags & 32u) != 0u) {
        uint cslot = m.flags >> 16u;
        if (cslot >= 16384u) discard_fragment();
        clip_cov = clip_coverage(clips[cslot], pt, 0.5f / max(u.scale, 1.0f));
        if (clip_cov <= 0.0005f) discard_fragment();
    } else if (clip_reject(m.clip, pt)) {
        discard_fragment();
    }
    constexpr sampler s(mag_filter::linear, min_filter::linear, address::clamp_to_edge);
    float4 c = tex.sample(s, in.uv);
    float4 pm = (texels & 1u) != 0u ? c : float4(c.rgb * c.a, c.a);
    float4 out_col;
    if ((texels & 4u) != 0u) {
        // Another process made them, and one that is no number would stay in everything that blends with it.
        out_col = select(clamp(c, float4(-1.0f, -1.0f, -1.0f, 0.0f), float4(2.0f, 2.0f, 2.0f, 1.0f)), float4(0.0f), isnan(c))
                  * tint.a;
    } else {
        pm *= tint;
        out_col = (texels & 2u) != 0u ? p3_to_target(pm) : to_target(pm);
    }
    out_col *= clip_cov * rim_cov;
    if (out_col.a <= 0.0005f) discard_fragment();
    return out_col;
}

// vs_fullscreen covers the target with one triangle.
struct FullscreenVOut {
    float4 pos [[position]];
    float2 uv;
};

vertex FullscreenVOut vs_fullscreen(uint vid [[vertex_id]]) {
    float2 p = float2(float((vid << 1u) & 2u), float(vid & 2u));
    FullscreenVOut out;
    out.pos = float4(p * 2.0f - 1.0f, 0.0f, 1.0f);
    out.uv = float2(p.x, 1.0f - p.y);
    return out;
}

// The blurs of glass are the levels of one texture. A texel of the first is 2 points wide, and each
// level is a wider blur of the one before, at half its size. From ZeroKit, as is fs_glass: see there.
fragment float4 fs_blur_first(
    FullscreenVOut in            [[stage_in]],
    texture2d<float> src         [[texture(0)]],
    constant float2 &half_pt     [[buffer(0)]]
) {
    constexpr sampler s(mag_filter::linear, min_filter::linear, address::clamp_to_edge);
    return 0.25f * (src.sample(s, in.uv - half_pt) + src.sample(s, in.uv + half_pt)
        + src.sample(s, in.uv + float2(half_pt.x, -half_pt.y)) + src.sample(s, in.uv + float2(-half_pt.x, half_pt.y)));
}

static inline float4 blur_13(texture2d<float> src, sampler s, float2 uv) {
    float2 texel = 1.0f / float2(src.get_width(), src.get_height());
    float2 a = texel * 1.960085f, b = texel * 3.920676f;
    float4 cross = src.sample(s, uv - float2(a.x, 0.0f)) + src.sample(s, uv + float2(a.x, 0.0f))
        + src.sample(s, uv - float2(0.0f, a.y)) + src.sample(s, uv + float2(0.0f, a.y));
    float4 corners = src.sample(s, uv - a) + src.sample(s, uv + a)
        + src.sample(s, uv + float2(a.x, -a.y)) + src.sample(s, uv + float2(-a.x, a.y));
    float4 far = src.sample(s, uv - float2(b.x, 0.0f)) + src.sample(s, uv + float2(b.x, 0.0f))
        + src.sample(s, uv - float2(0.0f, b.y)) + src.sample(s, uv + float2(0.0f, b.y));
    return src.sample(s, uv) * 0.105497f + cross * 0.090186f + corners * 0.077098f + far * 0.056341f;
}

fragment float4 fs_blur(FullscreenVOut in [[stage_in]], texture2d<float> src [[texture(0)]]) {
    constexpr sampler s(mag_filter::linear, min_filter::linear, address::clamp_to_edge);
    return blur_13(src, s, in.uv);
}

// How bright it is under each watched piece of glass, 0..1 as sRGB has it: what glass_tell reads. It draws nothing.
fragment float4 fs_look(
    FullscreenVOut in            [[stage_in]],
    texture2d<float> src         [[texture(0)]],
    constant float4 *box         [[buffer(0)]],
    constant uint *slot          [[buffer(1)]],
    constant uint &count         [[buffer(2)]],
    constant float2 &size        [[buffer(3)]],
    device float *seen           [[buffer(4)]]
) {
    constexpr sampler s(mag_filter::linear, min_filter::linear, address::clamp_to_edge);
    for (uint i = 0u; i < count; i++) {
        float light = 0.0f;
        for (uint k = 0u; k < 32u; k++) {
            float2 at = (float2(float(k % 8u), float(k / 8u)) + 0.5f) / float2(8.0f, 4.0f);
            float3 c = src.sample(s, mix(box[i].xy, box[i].zw, at) / size).rgb;
            light += dot(c * c, float3(0.2126f, 0.7152f, 0.0722f));
        }
        seen[slot[i]] = sqrt(light / 32.0f);
    }
    return float4(0.0f);
}

// Glass and blurs. Both cover a box that glass_mac.inc measured and read their quads by number.
struct GlassVOut {
    float4 pos [[position]];
};

vertex GlassVOut vs_glass(uint vid [[vertex_id]], constant float4 &box [[buffer(0)]], constant FrameUniforms &u [[buffer(1)]]) {
    float2 pt = box.xy + box.zw * float2(float(vid & 1u), float(vid >> 1u));
    return GlassVOut { float4(to_ndc_pt(pt, u.viewport_pt), 0.0f, 1.0f) };
}

constexpr sampler GLASS_SAMPLER(mag_filter::linear, min_filter::linear, mip_filter::linear, address::clamp_to_edge);

static inline float glass_clip(device const QuadInst &q, device const ClipRect *clips, float2 pt, float aa) {
    if ((q.flags & 32u) == 0u) return clip_reject(q.clip, pt) ? 0.0f : 1.0f;
    uint slot = q.flags >> 16u;
    return slot < 16384u ? clip_coverage(clips[slot], pt, aa) : 0.0f;
}

// The blurs of bars and materials. AppKit's see only what is inside their own box, so each box has a place of its own
// on a sheet, with nothing around it. Alpha counts how much of the blur fell on the box, and divides it out again.
struct FilmBox {
    float4 to;   // on the sheet, in texels
    float4 from; // in the window, in points
};

struct FilmVOut {
    float4 pos [[position]];
    float2 pt;
    float4 from [[flat]];
};

// `sheet` is its size in texels, how many texels to draw around each box, and how many points a texel has.
vertex FilmVOut vs_film(uint vid [[vertex_id]], uint iid [[instance_id]], constant FilmBox *boxes [[buffer(0)]], constant float4 &sheet [[buffer(1)]]) {
    FilmBox b = boxes[iid];
    float2 at = b.to.xy - sheet.z + (b.to.zw + 2.0f * sheet.z) * float2(float(vid & 1u), float(vid >> 1u));
    FilmVOut out;
    out.pos = float4(to_ndc_pt(at, sheet.xy), 0.0f, 1.0f);
    out.pt = b.from.xy + (at - b.to.xy) * sheet.w;
    out.from = b.from;
    return out;
}

constexpr sampler FILM_SAMPLER(mag_filter::linear, min_filter::linear, mip_filter::linear, address::clamp_to_zero);

// `look` is the size of the window in points, the size of a texel, and how many samples across it hit every pixel once.
fragment float4 fs_film_first(FilmVOut in [[stage_in]], texture2d<float> src [[texture(0)]], constant float4 &look [[buffer(0)]]) {
    constexpr sampler s(mag_filter::linear, min_filter::linear, address::clamp_to_edge);
    uint n = uint(look.w);
    float4 sum = float4(0.0f);
    for (uint i = 0u; i < n * n; i++) {
        float2 pt = in.pt + look.z * ((float2(float(i % n), float(i / n)) + 0.5f) / float(n) - 0.5f);
        if (any(pt < in.from.xy) || any(pt >= in.from.xy + in.from.zw)) continue;
        sum += float4(clamp(src.sample(s, pt / look.xy).rgb, 0.0f, 1.0f), 1.0f);
    }
    return sum / float(n * n);
}

// The 13 samples of ZeroKit's blur, in the order that fs_blur has them.
fragment float4 fs_film(FullscreenVOut in [[stage_in]], texture2d<float> src [[texture(0)]]) {
    return blur_13(src, FILM_SAMPLER, in.uv);
}

// The blur of a material, one direction at a time: a real Gaussian of 29 points. AppKit asks for 30, and what comes out
// is closest to 29.
fragment float4 fs_film_wide(FilmVOut in [[stage_in]], texture2d<float> src [[texture(0)]], constant float2 &step [[buffer(0)]]) {
    float2 size = float2(src.get_width(), src.get_height());
    float2 uv = in.pos.xy / size, d = step / size;
    float4 sum = src.sample(FILM_SAMPLER, uv, level(0.0f));
    float total = 1.0f;
    for (float i = 1.0f; i < 24.0f; i += 2.0f) {
        // A texel is 4 points. Two of them are one sample between them.
        float a = exp(-i * i / 105.1f), b = exp(-(i + 1.0f) * (i + 1.0f) / 105.1f);
        float2 off = d * (i + b / (a + b));
        sum += (a + b) * (src.sample(FILM_SAMPLER, uv + off, level(0.0f)) + src.sample(FILM_SAMPLER, uv - off, level(0.0f)));
        total += 2.0f * (a + b);
    }
    return sum / total;
}

// The level of the 13-sample blur that looks like a blur of `radius`.
static inline float film_level(float radius) {
    float r = radius * 0.8f;
    return log2(r < 2.0f ? r * 0.5f + 1.0f : r) + 0.03f;
}

static inline float3 film_blur(texture2d<float> sheet, float2 uv, float lod) {
    float4 c = sheet.sample(FILM_SAMPLER, uv, level(lod));
    return c.rgb / max(c.a, 1.0e-3f);
}

static inline float3 saturated(float3 c, float by) { return mix(float3(dot(c, float3(0.2126f, 0.7152f, 0.0722f))), c, by); }

// What macOS 27 draws under a bar and as a material (Style.frost, ui.Veil), step by step as its layers have it.
// mac_tests/native.m measures the two against each other. All colors are encoded sRGB, as they are in AppKit.
// second_ink.x says which of the VEIL_ kinds it is.
fragment float4 fs_edge(
    GlassVOut in                   [[stage_in]],
    device const QuadInst *quads   [[buffer(0)]],
    constant FrameUniforms &u      [[buffer(1)]],
    device const ClipRect *clips   [[buffer(2)]],
    constant uint &quad_ix         [[buffer(3)]],
    constant float2 &target_px     [[buffer(4)]],
    constant float4 &place         [[buffer(6)]], // where a point of the window is on the sheet: offset, then scale
    texture2d<float> sheet         [[texture(0)]]
) {
    device const QuadInst &q = quads[quad_ix];
    float2 pt = frag_pt(in.pos, u.viewport_pt, target_px, u.scale);
    float aa = 0.5f / max(u.scale, 1.0f);
    float2 half_sz = q.rect.zw * 0.5f;
    float2 p = pt - (q.rect.xy + half_sz);
    float rad = quad_corner_radius(p, q.radii);
    bool sharp = all(q.radii <= 0.01h);
    float2 lo = q.rect.xy, hi = q.rect.xy + q.rect.zw;
    float cov = sharp ? float(all(pt >= lo) && all(pt < hi))
        : clamp(0.5f - sdf_rrect(p, half_sz, rad, (q.flags & 1u) != 0u) / (2.0f * aa), 0.0f, 1.0f);
    float shown = clamp(float(q.border.w), 0.0f, 1.0f);
    float k = cov * shown * glass_clip(q, clips, pt, aa);
    if (k <= 0.0005f) discard_fragment();
    float4 how = q.kind == 0u ? float4(q.second_ink) : float4(0.0f);
    // A vibrant color: a part of what is under it, and a little light more or less. The pipeline adds or takes it.
    if (how.x > 1.5f) return float4(float3(abs(how.z)), 1.0f - how.y) * k;
    // The opacity of the box is in both the fill and `shown`.
    float4 tint = q.kind == 0u ? to_target(float4(q.fill)) / max(shown, 0.004f) : float4(0.0f);
    tint.a = saturate(tint.a);
    // Without a place on the sheet there is only the tint.
    if (!(place.z > 0.0f)) return tint * k;
    float2 uv = place.xy + pt * place.zw;
    float3 c;
    if (how.x > 0.5f) {
        // Under a bar. The mask runs from 1 at the edge of the window to less at the end of the bar.
        bool left = how.y > 1.5f;
        float far = left ? pt.x - lo.x : how.y > 0.0f ? pt.y - lo.y : hi.y - pt.y, h = left ? q.rect.z : q.rect.w;
        float ramp = min(32.0f, h * 0.5f);
        float t = saturate((far - h + 2.0f * ramp) / (2.0f * ramp));
        float mask = 1.0f - (1.0f - how.z) * (t < 0.5f ? 2.0f * t * t : 1.0f - 2.0f * (1.0f - t) * (1.0f - t));
        float radius = clamp(2.0f + (h - 52.0f) / 76.0f, 2.0f, 2.5f);
        float3 near = film_blur(sheet, uv, film_level(2.0f * radius * mask)) * (1.0f - tint.a) + tint.rgb;
        float3 wide = film_blur(sheet, uv, film_level(32.0f)) * (1.0f - tint.a) + tint.rgb;
        // Some of the wide blur, more where it is darker or lighter than the narrow one.
        c = mix(near, min(near, wide), float(q.shadow.x));
        c = mix(c, max(c, wide), float(q.shadow.y));
        c = mix(c, wide, float(q.shadow.z));
        c = saturated(c, 1.25f) + 0.03f;
        // Ours: a bar without a line at its end fades out over its last points.
        if (how.w > 0.0f) k *= 1.0f - smoothstep(h - how.w, h, far);
    } else {
        // A material: more color, its fill, and no darker or no lighter than its tone.
        c = saturate(saturated(film_blur(sheet, uv, 0.0f), 1.0f + how.y));
        c = c * (1.0f - tint.a) + tint.rgb;
        c = how.z < 0.0f ? min(c, -how.z) : max(c, how.z);
    }
    // The wide blur moves less than one 8-bit step over many points; noise keeps it from banding.
    return float4(clamp(c + ign_dither(in.pos.xy), 0.0f, 1.0f), 1.0f) * k;
}

// The optics below are a port of the Liquid Glass of ZeroKit (github.com/OskarGroth/ZeroKit), whose author
// measured them on macOS 27. Copyright (c) 2026 Oskar Groth / Cindori, MIT License: THIRD_PARTY_NOTICES.md.

// How far a point is from the edge of a shape, and which way is out.
struct GlassEdge {
    float d;
    float2 out;
};

// The continuous corners of Core Animation, which turn into a plain circle where there is no room for them.
static inline GlassEdge glass_edge(float2 p, float2 half_size, float radius) {
    float most = max(min(half_size.x, half_size.y), 0.5f);
    float r = clamp(radius, 0.0f, most);
    float2 side = float2(p.x >= 0.0f ? 1.0f : -1.0f, p.y >= 0.0f ? 1.0f : -1.0f);
    float2 q = abs(p) - half_size;
    float2 flat = q.x > q.y ? float2(1.0f, 0.0f) : float2(0.0f, 1.0f);
    if (r < 0.25f) return GlassEdge { length(max(q, 0.0f)) + min(max(q.x, q.y), 0.0f), flat * side };
    // A capsule has room for the smooth way into the curve along its sides, and none at its ends.
    float2 full = smoothstep(half_size * 0.65f, half_size * 0.98f, float2(r)), arc = max(q + r, 0.0f);
    float circle = mix(full.x, full.y, arc.x / max(arc.x + arc.y, 1e-4f));
    // Which way is out turns at once on a capsule, as if its end was a plain half circle.
    float2 in = q + r * mix(SMOOTH_REACH, 1.0f, max(full.x, full.y));
    float2 c = max(float2(0.0f), in);
    float c_len = length(c);
    return GlassEdge { corner_edge(q, r, circle), (c_len > 1e-5f ? c / c_len : flat) * side };
}

// Pieces of one group grow into each other when they are less than half of this apart.
constant float GLASS_MERGE = 16.0f;

// All pieces of a group at one point, with the looks of the near ones mixed the way their shapes are.
struct GlassAt {
    float d;
    float2 out;
    float4 look;
    float4 tint;
    float4 solid;
    // Half the shorter side, and how much of a card the piece is: 0 for buttons and bars. Large glass blurs more.
    float half_min, card;
    float clip;
    float2 slope;
    // From the light look at 0 to the dark one at 1.
    float night;
};

static inline GlassAt glass_piece(float2 pt, device const QuadInst &q, device const ClipRect *clips, float aa) {
    float2 half_size = q.rect.zw * 0.5f;
    float2 p = pt - (q.rect.xy + half_size);
    GlassEdge e = glass_edge(p, half_size, quad_corner_radius(p, q.radii));
    float half_min = max(min(half_size.x, half_size.y), 1.0f);
    float card = saturate((half_min - 32.0f) / 48.0f);
    // The rim of glass taller than 64 points faces a little towards its middle, unless it is flat.
    float2 oval = float2(p.x, p.y * half_size.x / max(half_size.y, 1.0f));
    float oval_len = length(oval);
    if (oval_len > 1e-4f) e.out = mix(e.out, oval / oval_len, 0.5f * float(q.border.x) * saturate((half_min - 32.0f) * 0.5f) * float(q.shadow.w >= 0.0h));
    return GlassAt {
        e.d, e.out, float4(q.border), to_target(float4(q.fill)), to_target(float4(q.second_ink)), half_min, card,
        glass_clip(q, clips, pt, aa), float2(0.0f),
        (uint(q.shadow.y) & 2u) != 0u ? float(uint(q.shadow.y) & 1u) : float(q.second_ink.w)
    };
}

static inline GlassAt glass_at(float2 pt, device const QuadInst *quads, constant uint *ix, uint n, device const ClipRect *clips, float aa) {
    GlassAt a = glass_piece(pt, quads[ix[0]], clips, aa);
    for (uint i = 1u; i < n; i++) {
        GlassAt b = glass_piece(pt, quads[ix[i]], clips, aa);
        // The part that this piece has here, 0..1.
        float t = saturate(0.5f + 0.5f * (a.d - b.d) / GLASS_MERGE);
        a.d = mix(a.d, b.d, t) - GLASS_MERGE * t * (1.0f - t);
        a.out = mix(a.out, b.out, t);
        a.look = mix(a.look, b.look, t);
        a.tint = mix(a.tint, b.tint, t);
        a.solid = mix(a.solid, b.solid, t);
        a.half_min = mix(a.half_min, b.half_min, t);
        a.card = mix(a.card, b.card, t);
        a.clip = mix(a.clip, b.clip, t);
        a.night = mix(a.night, b.night, t);
    }
    a.out /= max(length(a.out), 1e-3f);
    return a;
}

// The slope of the waves of a ripple. It turns which way the edge faces, so the light at the rim sways as they
// pass. ZeroKit stops there; here the waves also bend and light what is under the whole piece (glass_draw).
static inline float2 glass_ripples(float2 pt, device const QuadInst *quads, constant uint *ix, uint n) {
    float2 turn = float2(0.0f);
    for (uint i = 0u; i < n; i++) {
        device const QuadInst &q = quads[ix[i]];
        if ((uint(q.shadow.y) & 16u) == 0u) continue;
        float age = q.second_ink.z;
        float2 away = pt - (q.rect.xy + q.rect.zw * 0.5f) - float2(q.second_ink.xy);
        float far = length(away);
        float height = sin(far * 0.24f - age * 17.0f) * exp(-age * 2.8f - abs(far - age * 210.0f) * 0.024f);
        turn += away / max(far, 2.0f) * height * 0.24f;
    }
    return turn;
}

static inline float glass_luma(float3 c) { return dot(c, float3(0.2126f, 0.7152f, 0.0722f)); }

// The level that is as blurred as Core Animation's blur of this radius in points.
static inline float glass_level(float radius) {
    float r = radius * 0.8f;
    return log2(r < 2.0f ? r * 0.5f + 1.0f : r);
}

// How far light is bent `depth` points inside the edge: `most` at the edge itself and nothing from `width` on,
// the way a quarter circle does it.
static inline float glass_bend(float depth, float width, float most) {
    float t = saturate(depth / width);
    return most * (1.0f - sqrt(t * (2.0f - t)));
}

// Presses bright colors down, more the brighter they are, and makes them a little stronger for it.
static inline float3 glass_press_bright(float3 c, float amount) {
    float luma = glass_luma(c), k = saturate(1.0f - luma * amount);
    return mix(float3(luma * k), c * k, 1.0f + 0.3f * (1.0f - k));
}

// Moves what was black to `black` and white to `white`, and the color apart from that by `color`.
static inline float3 glass_grade(float3 c, float white, float black, float color) {
    float luma = glass_luma(c);
    return black + (white - black) * luma + color * (c - luma);
}

// Keeps dark glass dark enough for words over anything bright. Apple's doesn't: this is ours, so that a white label
// has a contrast of 4.5 on it. Nothing changes over what is dark already. Strong colors need more of it, and so
// does less frosted glass, since themes with a tinted ink have that.
static inline float3 glass_dim(float3 c, float frost) {
    c = saturate(c);
    float light = glass_luma(c * c), knee = 0.07f;
    if (light <= knee) return c;
    float strong = 1.0f - min3(c.r, c.g, c.b) / max3(c.r, c.g, c.b);
    float most = mix(0.178f, 0.11f, saturate(max(strong, (1.0f - frost) / 0.3f)));
    float kept = knee + (most - knee) * (1.0f - exp((knee - light) / (most - knee)));
    return c * sqrt(kept / light);
}

// Large glass takes more of bright things away.
static inline float glass_press(float half_min) { return mix(0.4f, 0.65f, saturate((half_min - 32.0f) / 20.0f)); }

// The tone of glass over `c`. `press` is how much of bright things it takes away where it is dark. Without frost
// it is the same in light and dark: a veil of light, measured on macOS 27.2.
static inline float3 glass_tone(float3 c, float frost, float press, bool dark, bool plain, bool flat) {
    // Between clear and regular, strong colors would come too close to the words on them.
    float3 veil = glass_grade(c, 1.081f, 0.125f, plain ? 1.066f : mix(1.066f, 0.956f, smoothstep(0.0f, 0.3f, frost)));
    if (flat) veil = dark ? glass_grade(c, 0.8f, 0.05f, 1.0f) * 0.95f + 0.05f : glass_grade(c, 0.95f, 0.2f, 1.0f) * 0.9f + 0.1f;
    if (frost <= 0.0f) return veil;
    float3 full = dark ? glass_grade(glass_press_bright(c, press), 1.125f, flat ? 0.08f : 0.125f, 1.3f)
        : glass_grade(glass_press_bright(c, 0.06f), flat ? 0.96f : 1.03f, 0.4f, 1.2f) * 0.8f + 0.2f;
    if (dark && !plain) full = glass_dim(full, frost);
    float3 out = mix(veil, full, frost);
    if (dark || plain) return out;
    // Less frosted, light glass over something dark needs some more light for dark words. The Mac's has it already.
    float light = sqrt(glass_luma(out * out));
    return mix(out, float3(1.0f), max(mix(0.55f, 0.51f, saturate((frost - 0.7f) / 0.3f)) - light, 0.0f) / (1.0f - light) * smoothstep(0.3f, 0.7f, frost));
}

// How far large glass looks past its edge, at most. glass_sight counts on it.
constant float GLASS_REACH = 140.0f;

// The color that light along the rim has over `c`. Clear glass has more of it. Miso gives it AppKit's gain of 1.2. In the
// Swift app on macOS 27 the rim has none of that: 99 of 255 over its dark sidebar, which this gives, and 110 with it.
static inline float3 glass_shine(float3 c, float frost) {
    float3 full = float3(
        dot(c, float3(1.1202f, -0.1894f, -0.0190f)),
        dot(c, float3(-0.0563f, 0.9871f, -0.0191f)),
        dot(c, float3(-0.0563f, -0.1893f, 1.1574f))) + 0.1471f;
    return clamp(mix(1.337f * c - 0.075f * glass_luma(c) + 0.2f, full, frost), -0.75f, 1.0f);
}

// The same over a lens, whose lights were measured without the gain.
static inline float3 lens_shine(float3 c) { return clamp(1.337f * c - 0.075f * glass_luma(c) + 0.2f, -0.75f, 1.0f); }

// About 1 - the integral of a Gaussian, from -2 to 2.
static inline float glass_fall(float x) {
    float t = clamp(x, -2.0f, 2.0f), t2 = t * t;
    return ((((0.00295448f * t2 - 0.0344543f) * t2 + 0.168213f) * t2 - 0.560546f) * t) + 0.5f;
}

// The shadow of glass at `d` from its outline 8 points higher: how strong it is, 0..1. AppKit mixes the one of small
// glass with that of large glass, which is a lift of 0.5. What floats higher has a darker one.
static inline float glass_shadow(float d, float lift, bool dark) {
    float large = saturate(2.0f * lift);
    return mix(0.0125f, dark ? 0.179f : 0.12f, large) * max(2.0f * lift, 1.0f) * glass_fall(d / mix(4.2426f, 24.0f, large));
}

// Light that comes from `facing` = 1, on what `spread` still faces it.
static inline float glass_lit(float facing, float spread) { return saturate((facing - spread) / (1.0f - spread)); }

// A tint with a color of its own colors the light that comes through. A gray one covers it.
static inline float3 glass_tinted(float3 c, float4 tint, bool dark) {
    if (tint.a <= 0.001f) return c;
    float3 t = tint.rgb / tint.a;
    float strength = smoothstep(0.12f, 0.35f, max3(t.r, t.g, t.b) - min3(t.r, t.g, t.b));
    float luma = glass_luma(c);
    float3 through = saturate(dark ? (0.204f - 0.242f * t) * luma + (1.037f * t - 0.031f) : t * (0.6f + 0.4f * luma));
    float3 cover = saturate(glass_luma(t) >= 0.5f ? 0.28f * c + 0.84f * t : 0.32f * c + 0.88f * t);
    return mix(c, mix(mix(t, cover, smoothstep(0.35f, 0.75f, tint.a)), through, strength), tint.a);
}

// The blurs of glass are steps: `near` has a texel for each point, and each level of `blur` is wider than the one
// before. Between two of them it is a mix, also in AppKit. Where the window is clear there is nothing to see, which isn't
// black: what is there counts alone.
static inline float3 glass_seen(texture2d<float> near, texture2d<float> blur, float2 uv, float lod) {
    float4 c = blur.sample(GLASS_SAMPLER, uv, level(max(lod - 1.0f, 0.0f)));
    if (lod < 1.0f) c = mix(near.sample(GLASS_SAMPLER, uv), c, max(lod, 0.0f));
    return c.rgb / max(c.a, 1e-3f);
}

// What is seen through the glass at `pt`, before any light on it.
static inline float3 glass_body(float2 pt, GlassAt a, float frost, bool dark, bool plain, bool flat, float2 viewport, texture2d<float> blur, texture2d<float> near) {
    float2 uv = pt / viewport, out = a.out / viewport;
    float depth = -a.d;
    // The blur changes with how deep under the glass the light comes from.
    float deep = 0.8f * a.card, shallow = 0.4f * a.card;
    // The rim is as wide and bends as much as half the height of the glass says, clear glass more, up to a limit.
    // What it takes from outside has another one, which only very large glass comes to.
    float inner = -glass_bend(depth, min(20.0f, mix(0.72f, 0.5f, frost) * a.half_min), min(60.0f, mix(1.3f, 1.0f, frost) * a.half_min));
    float outer = glass_bend(depth, clamp(0.4f * a.half_min, 16.0f, GLASS_REACH), clamp(0.5f * a.half_min, 16.0f, GLASS_REACH));
    float2 from = float2(inner, outer) - depth;
    float2 radius = mix(float2(deep), float2(shallow), saturate((from + a.half_min) / max(a.half_min - 1.0f, 1e-4f)));
    radius = mix(mix(float2(1.5f), float2(0.75f), saturate((from + a.half_min) / a.half_min)), 10.0f * mix(radius, float2(0.5f), saturate(from + 1.0f)), frost);
    // Flat glass is as blurred at its edge as in its middle, and clear glass is blurred too.
    if (flat) radius = mix(10.0f + 10.0f * saturate((a.half_min - 24.0f) / 36.0f), 4.0f + 4.0f * a.card, frost);
    float2 lod = float2(glass_level(radius.x), glass_level(radius.y));

    float3 seen = glass_seen(near, blur, uv + inner * out, lod.x);
    // The same place again, blurred and not bent, darkens it on dark glass and lightens it on light.
    float soft_lod = glass_level(16.0f);
    float3 soft = glass_seen(near, blur, uv, soft_lod);
    float3 c = mix(mix(seen, dark ? min(seen, soft) : max(seen, soft), 0.9f * frost), soft, 0.5f * frost);
    // The very edge shows what lies around the glass.
    if (!flat) c = mix(c, glass_seen(near, blur, uv + outer * out, lod.y), 0.6f * frost * saturate(a.d + 1.0f));
    c = glass_tone(c, frost, glass_press(a.half_min), dark, plain, flat);

    // Large glass takes on the color of all that is around it.
    float bleed = mix(0.0f, dark ? 0.8f : 0.5f, a.card) * frost;
    if (!flat && bleed > 0.001f) {
        float reach = min(0.7f * a.half_min, GLASS_REACH), far = glass_bend(depth, reach, reach);
        float3 around = glass_seen(near, blur, uv + far * out, glass_level(reach));
        around = dark ? glass_grade(around, 0.5f, 0.125f, 1.0f) : glass_grade(around, 1.0f, 0.9f, 1.2f);
        float luma = saturate(glass_luma(c)), room = dark ? 1.0f - luma : luma;
        float part = room * room * saturate(1.0f - a.d);
        c = mix(c, around, part * part * bleed);
    }
    return c;
}

// The same for glass that doesn't blur, over the picture itself: the usual tone, and only the outer part bends.
static inline float3 glass_unblurred(float2 pt, GlassAt a, bool dark, bool flat, float4 place, texture2d<float> sharp) {
    float2 at = pt - a.out * glass_bend(max(-a.d, 0.0f), 0.55f * a.half_min, 1.1f * a.half_min);
    return glass_tone(sharp.sample(GLASS_SAMPLER, at * place.zw - place.xy).rgb, 1.0f, glass_press(a.half_min), dark, true, flat);
}

// The glass of macOS 26, measured in the Swift app: one even point of light inside its edge, and a shadow that is wide
// and weak. In a light window behind others the edge of large glass is darker than the glass, and nothing casts a shadow.
static inline float bare_light(float depth, float px, bool dark, bool flat) {
    float ring = saturate(depth / px + 0.5f) * saturate((1.0f - depth) / px + 0.5f);
    return ring * (dark ? (flat ? 0.135f : 0.105f) : flat ? 0.0f : 0.9f);
}
static inline float bare_shadow(float fallen) { return 0.0625f * (1.0f - clamp(fallen / 18.0f, -1.0f, 1.0f) * (1.5f - 0.5f * min(fallen * fallen / 324.0f, 1.0f))); }

// Glass: see glass_body. Light runs along its rim, and a thin dark line and a soft shadow lie around it.
// `below` is what the pixel shows without the glass, when the GPU can read it. `clear` glass is glass_unblurred. `fallen`
// is how far the pixel is from the outline of the glass 8 points further down.
static inline QuadFOut glass_draw(
    bool dark, float4 pos, float2 pt, float4 below, GlassAt a, float fallen, float4 lanes, constant FrameUniforms &u, texture2d<float> blur, texture2d<float> near,
    bool clear, float4 place, texture2d<float> sharp
) {
    uint tone = uint(lanes.y);
    bool solid = (tone & 2u) != 0u, contrast = (tone & 4u) != 0u, plain = uint(lanes.x) >> 10u != 0u;
    // In a window that isn't active glass is flat: no light, no shadow, and nothing of what lies around it.
    bool flat = lanes.w < 0.0f;
    // The glass of macOS 26 has no dark line: `GlassLook.is_outlined`.
    bool bare = abs(lanes.w) >= 4.0f;
    float px = 1.0f / max(u.scale, 1.0f), aa = 0.5f * px;
    float frost = a.look.x, press = a.look.y, lift = a.look.z, shade = flat ? 0.0f : lanes.z, shine = bare ? 0.0f : max(lanes.w, 0.0f);
    float cov = saturate(0.5f - a.d / px), depth = -a.d;

    float3 face = a.solid.rgb;
    if (!solid && cov > 0.0f) {
        face = clear ? glass_unblurred(pt, a, dark, flat, place, sharp)
            : glass_body(pt + a.slope * 40.0f, a, frost, dark, plain, flat, max(u.viewport_pt, float2(1.0f)), blur, near);
        face = saturate(face - a.slope.y * 0.5f);
        // Dark glass of macOS 26 is hardly brighter than what is under it.
        if (bare) face = saturate(face - (dark ? (flat ? 0.035f : 0.09f) : flat ? -0.032f : mix(-0.04f, 0.012f, saturate((a.half_min - 20.0f) * 0.25f))) * frost);
        // A faint shadow of the upper rim on the inside.
        float ring = fallen / 5.0f;
        if (!clear && !flat) face *= 1.0f - 0.06f * frost * saturate(glass_fall(ring * 0.7071f) - glass_fall((ring + 0.8f) * 0.7071f));
    }
    if (cov > 0.0f) {
        face = solid ? face * (1.0f - a.tint.a) + a.tint.rgb : glass_tinted(face, a.tint, dark);
        face = saturate(mix(face, float3(1.0f), press * (dark ? 0.12f : 0.18f)));
    }

    // The dark line is a point wide, on every display, and strongest at the sides. Clear glass has it only there. Around
    // light frosted glass it goes further.
    float line = 0.0f;
    if (cov < 1.0f && a.d < 1.0f + aa && !solid && !bare) {
        float spread = mix(0.258819f, flat ? -0.5f : dark ? 0.258819f : -0.275637f, frost);
        float k = (1.0f - cov) * saturate((1.0f - a.d) / px + 0.5f);
        float l = glass_lit(a.out.x, spread) * k, r = glass_lit(-a.out.x, spread) * k;
        line = (l / (1.5f - 0.5f * l) + r / (1.5f - 0.5f * r)) * (flat ? mix(1.0f, 1.25f, frost) : min(shine, 1.0f));
    }
    // Light falls on the rim from above and leaves it at the bottom: a bright line, and a glow behind it.
    float light = 0.0f;
    if (!contrast && !solid) {
        float angle = mix(1.396263f, 1.570796f, saturate((a.half_min - 48.0f) / 48.0f)), narrow = cos(angle), wide = cos(angle * 0.65f);
        float in = saturate(depth / px + 0.5f);
        float edge = depth < 1.0f ? (1.0f - 0.75f * saturate(depth)) * in * saturate((1.0f - depth) / px + 0.5f) : 0.0f;
        float glow = (1.0f - saturate(depth / 8.0f)) * in;
        float top = glass_lit(-a.out.y, wide) * glow, bottom = glass_lit(a.out.y, wide) * glow;
        // The line is brighter than the color it goes to: it can be over 1.
        light = shine * ((glass_lit(-a.out.y, narrow) + glass_lit(a.out.y, narrow)) * edge
            + top / (12.3333f - 11.3333f * top) + bottom / (12.3333f - 11.3333f * bottom));
    }

    float shadow = lift > 0.0f || clear ? saturate(glass_shadow(fallen, lift, dark) * shade) : 0.0f;
    if (bare) shadow = bare_shadow(fallen) * shade;
    float3 under = below.rgb * (1.0f - shadow);
    float3 c = face;
    float hidden = cov;
    if (cov < 1.0f) {
        float3 toned = min(glass_tone(under, frost, glass_press(a.half_min), dark, plain, flat), under);
        c = face * cov + mix(under, toned, line) * (1.0f - cov);
        c = saturate(c * (1.0f - (flat ? 0.1875f : 0.25f) * line * (3.0f - 2.0f * c)));
        // Over nothing the line is a shadow, as dark as it is over white.
        hidden = cov + (1.0f - cov) * min(max(line * mix(0.25f, 1.0f, below.a), light), 1.0f);
    }
    c = saturate(c * (1.0f - light) + glass_shine(c, frost) * light) - under * (1.0f - hidden);
    if (bare && !solid && !contrast) {
        c += (float3(hidden) - c) * bare_light(depth, px, dark, flat);
        if (flat && !dark) c *= 1.0f - 0.097f * saturate(depth / px + 0.5f) * saturate((1.0f - depth) / px + 0.5f) * saturate((a.half_min - 20.0f) * 0.25f);
    }
    if (solid || contrast) {
        float edge = saturate(1.0f + (a.d + aa) / max(px, 0.5f)) * cov;
        c = mix(c, float3(dark ? hidden : 0.0f), edge * (contrast ? 0.7f : 0.12f));
    }
    c = max(c + ign_dither(pos.xy) * hidden, float3(0.0f));

    float k = a.clip * a.look.w;
    float mask = (1.0f - (1.0f - hidden) * (1.0f - shadow)) * k;
    return QuadFOut { float4(c * k, mask), float4(0.0f, 0.0f, 0.0f, mask) };
}

// The line around a lens, over `c`: darker at its sides.
static inline float3 lens_line(float3 c, float2 out) {
    return c * mix(0.415f + 0.385f * c, 0.11f + 0.57f * c, smoothstep(0.5f, 0.87f, abs(out.x)));
}

// What a lens of height `tall` shows at `pt`: at its rim the light comes from further in, and all over it from further
// out, so what lies under it looks smaller. Outside of it there is the line around it.
static inline float3 lens_seen(float2 pt, float2 mid, float2 half_size, float radius, float px, bool whole, float4 place, texture2d<float> sharp) {
    float tall = 2.0f * min(half_size.x, half_size.y);
    GlassEdge e = glass_edge(pt - mid, half_size, radius);
    float2 at = pt;
    if (e.d < 0.0f) {
        at -= e.out * glass_bend(-e.d, 0.1f * tall, 0.15f * tall);
        if (whole) {
            GlassEdge f = glass_edge(at - mid, half_size, radius);
            at += f.out * glass_bend(max(-f.d, 0.0f), tall, 0.25f * tall);
        }
    }
    float3 c = sharp.sample(GLASS_SAMPLER, at * place.zw - place.xy).rgb;
    return mix(c, lens_line(c, float2(0.0f)), saturate(0.5f + e.d / px));
}

// How dark the shadow is that a ring along the rim of a lens throws, 4 points wide and 8 further down.
static inline float lens_shadow(float ring_d, float strength) {
    float ring = ring_d / 4.2426f;
    return saturate(strength * (glass_fall(ring) - glass_fall(ring + 0.9428f)));
}

// The thumb of a slider while it is held, as AppKit has it on macOS 27.2: measured over plain colors, stripes and
// ramps. Only the outer part of it bends, and it leaves the colors together. It comes and goes by `look.x` - 4 under
// the white of the thumb, so what lies outside of that fades with it.
static inline QuadFOut glass_clear(
    float4 pos, float2 pt, float3 under, GlassAt a, float ring_d, float4 lanes, float px, float4 place, texture2d<float> sharp
) {
    bool dark = a.night > 0.5f, contrast = (uint(lanes.y) & 4u) != 0u;
    float depth = max(-a.d, 0.0f), cov = saturate(0.5f - a.d / px), by = a.look.x - 4.0f;
    float3 c = under;
    if (cov > 0.0f) {
        float2 at = pt - a.out * glass_bend(depth, 0.36f * a.half_min, 0.6f * a.half_min * by);
        c = glass_grade(sharp.sample(GLASS_SAMPLER, at * place.zw - place.xy).rgb, 0.998f, 0.102f, 1.005f);
        float lit = abs(a.out.y), glow = saturate(1.0f - depth / 6.74f) * lit;
        float light = 0.407f * glow / (12.3333f - 11.3333f * glow) + 0.149f * lit * saturate((1.0f - depth) / px + 0.5f);
        c += light * min(float(lanes.w), 1.0f) * (lens_shine(c) - c);
    }
    float line = (1.0f - cov) * saturate((1.0f - a.d) / px + 0.5f) * by;
    float3 ink = contrast ? float3(dark ? 0.88f : 0.0f) : lens_line(under, a.out);
    float shadow = lens_shadow(ring_d, (dark ? 0.4f : 0.15f) * lanes.z * by), hidden = cov + line;
    c = max((saturate(c) * cov + ink * line) * (1.0f - shadow) + ign_dither(pos.xy) * hidden, float3(0.0f));
    float k = a.clip * a.look.w, mask = (1.0f - (1.0f - hidden) * (1.0f - shadow)) * k;
    return QuadFOut { float4(c * k, mask), float4(0.0f, 0.0f, 0.0f, mask) };
}

// The drop of clear glass that a held thumb turns into, as AppKit's switch has it on macOS 27.2: measured over waves,
// stripes and plain colors, at its three sizes. All of it grows with the lens but the line, the light and the shadow.
static inline QuadFOut glass_lens(
    float4 pos, float2 pt, float3 under, GlassAt a, float ring_d, device const QuadInst &q, float4 lanes, constant FrameUniforms &u,
    float4 place, texture2d<float> sharp
) {
    bool dark = a.night > 0.5f, contrast = (uint(lanes.y) & 4u) != 0u;
    float px = 1.0f / max(u.scale, 1.0f), depth = max(-a.d, 0.0f), cov = saturate(0.5f - a.d / px);
    float2 half_size = q.rect.zw * 0.5f, mid = q.rect.xy + half_size;
    float tall = 2.0f * a.half_min, radius = float(q.radii.x);
    float3 c = under;
    if (a.look.x >= 4.0f) return glass_clear(pos, pt, under, a, ring_d, lanes, px, place, sharp);
    if (a.look.x >= 2.0f) {
        // The one under the words of tabs. The track has room to be drawn in by 9 points, and nothing else shows.
        GlassEdge e = glass_edge(pt - mid, half_size, radius);
        float2 at = pt + e.out * glass_bend(depth, 0.5f * tall + 2.0f, 9.0f * (a.look.x - 2.0f));
        float k = a.clip * a.look.w * cov;
        return QuadFOut { float4(sharp.sample(GLASS_SAMPLER, at * place.zw - place.xy).rgb * k, k), float4(0.0f, 0.0f, 0.0f, k) };
    }
    bool whole = a.look.x < 0.5f;
    if (cov > 0.0f) {
        c = lens_seen(pt, mid, half_size, radius, px, whole, place, sharp);
        float edge = 1.0f - depth / (0.2f * tall);
        if (edge > 0.0f) {
            // The colors come apart along the rim: red from one side, blue from the other.
            float2 apart = 0.062f * tall * float2(0.259f * a.out.x - 0.966f * a.out.y, -0.966f * a.out.x - 0.259f * a.out.y);
            float3 sum = float3(0.0f), all = float3(0.0f);
            for (int i = 0; i < 8; i++) {
                float t = (float(i) - 3.5f) * 0.25f;
                float3 part = float3(max(t, 0.0f), 1.0f - abs(t), max(-t, 0.0f));
                sum += part * lens_seen(pt + apart * t, mid, half_size, radius, px, whole, place, sharp);
                all += part;
            }
            c = mix(c, sum / all, edge);
        }
        // Light on the rim, above and below.
        float lit = abs(a.out.y), glow = saturate(1.0f - depth / 8.0f) * lit;
        float light = 0.59f * glow / (12.3333f - 11.3333f * glow) + 0.23f * lit * saturate((1.0f - depth) / px + 0.5f);
        c += light * min(float(lanes.w), 1.0f) * (lens_shine(c) - c);
    }
    float line = (1.0f - cov) * saturate((1.0f - a.d) / px + 0.5f);
    float3 ink = contrast ? float3(dark ? 0.88f : 0.0f) : lens_line(under, a.out);
    // Its shadow falls into the lens too.
    float shadow = lens_shadow(ring_d, 0.1f * lanes.z), hidden = cov + line;
    c = max((saturate(c) * cov + ink * line) * (1.0f - shadow) + ign_dither(pos.xy) * hidden, float3(0.0f));
    float k = a.clip * a.look.w;
    float mask = (1.0f - (1.0f - hidden) * (1.0f - shadow)) * k;
    return QuadFOut { float4(c * k, mask), float4(0.0f, 0.0f, 0.0f, mask) };
}

// How far `p` is from a capsule that was `pull` times as wide before it was pulled into `half_size`, and which way out is.
static inline float glass_pulled(float2 p, float2 half_size, float2 pull, thread float2 &out) {
    GlassEdge e = glass_edge(p * pull, half_size * pull, half_size.y);
    float2 slope = e.out * pull;
    float steep = max(length(slope), 1e-4f);
    out = slope / steep;
    return e.d / steep;
}

#define GLASS_ARGS \
    GlassVOut in                   [[stage_in]], \
    device const QuadInst *quads   [[buffer(0)]], \
    constant FrameUniforms &u      [[buffer(1)]], \
    device const ClipRect *clips   [[buffer(2)]], \
    constant uint *ix              [[buffer(3)]], \
    constant float2 &target_px     [[buffer(4)]], \
    constant uint &count           [[buffer(5)]], \
    texture2d<float> blur          [[texture(0)]], \
    texture2d<float> near          [[texture(1)]], \
    constant float4 &place         [[buffer(6)]], \
    texture2d<float> sharp         [[texture(2)]]

static inline QuadFOut glass_pixel(
    float4 pos, float4 under, device const QuadInst *quads, constant FrameUniforms &u, device const ClipRect *clips,
    constant uint *ix, float2 target_px, uint count, texture2d<float> blur, texture2d<float> near,
    float4 place, texture2d<float> sharp
) {
    float2 pt = frag_pt(pos, u.viewport_pt, target_px, u.scale);
    float aa = 0.5f / max(u.scale, 1.0f);
    GlassAt a = glass_at(pt, quads, ix, count, clips, aa);
    if (a.clip * a.look.w <= 0.0005f) discard_fragment();
    a.slope = glass_ripples(pt, quads, ix, count);
    a.out = normalize(a.out + a.slope + float2(1e-5f, 0.0f));
    float fallen = 1e3f;
    float4 lanes = float4(quads[ix[0]].shadow);
    bool lens = (uint(lanes.y) & 8u) != 0u;
    if (a.d < 1.0f || lens || a.look.z > 0.0f) fallen = glass_at(pt - float2(0.0f, 8.0f), quads, ix, count, clips, aa).d;
    bool clear = lens && a.look.x >= 6.0f;
    if (clear) a.look.x = 1.0f;
    else if (lens && a.look.x >= 4.0f) {
        // It gives like a capsule that is pulled out of shape: its corners are as tall as it is, and `radius` wide.
        device const QuadInst &q = quads[ix[0]];
        float2 half_size = q.rect.zw * 0.5f, p = pt - q.rect.xy - half_size;
        float2 pull = float2(half_size.y / max(float(q.radii.x), 0.5f), 1.0f);
        a.d = glass_pulled(p, half_size, pull, a.out);
        float2 out;
        fallen = glass_pulled(p - float2(0.0f, 8.0f), half_size, pull, out);
    }
    if (lens && !clear) return glass_lens(pos, pt, under.rgb, a, fallen, quads[ix[0]], lanes, u, place, sharp);
    if (a.night <= 0.0f || a.night >= 1.0f) return glass_draw(a.night > 0.5f, pos, pt, under, a, fallen, lanes, u, blur, near, clear, place, sharp);
    // On its way from one look to the other.
    QuadFOut day = glass_draw(false, pos, pt, under, a, fallen, lanes, u, blur, near, clear, place, sharp);
    QuadFOut night = glass_draw(true, pos, pt, under, a, fallen, lanes, u, blur, near, clear, place, sharp);
    return QuadFOut { mix(day.color, night.color, a.night), mix(day.mask, night.mask, a.night) };
}

fragment QuadFOut fs_glass(GLASS_ARGS, float4 under [[color(0)]]) {
    return glass_pixel(in.pos, under, quads, u, clips, ix, target_px, count, blur, near, place, sharp);
}

// For GPUs that can't read what they draw on.
fragment QuadFOut fs_glass_plain(GLASS_ARGS) {
    float4 under = blur.sample(GLASS_SAMPLER, in.pos.xy / target_px, level(0.0f));
    return glass_pixel(in.pos, under, quads, u, clips, ix, target_px, count, blur, near, place, sharp);
}

// One new glyph or icon, drawn into its atlas from the staging buffer (uploads_mac.inc).
struct UploadUniforms {
    packed_uint4 rect;
    uint offset;
};

vertex float4 upload_vs(
    uint vid                    [[vertex_id]],
    constant UploadUniforms &u  [[buffer(0)]],
    constant float2 &atlas_px   [[buffer(1)]]
) {
    float2 corner = float2(float(vid & 1u), float(vid >> 1u));
    float2 px = float2(u.rect[0], u.rect[1]) + corner * float2(u.rect[2], u.rect[3]);
    return float4(px.x / atlas_px.x * 2.0f - 1.0f, 1.0f - px.y / atlas_px.y * 2.0f, 0.0f, 1.0f);
}

static inline uint upload_texel(float4 pos, constant UploadUniforms &u) {
    uint2 at = uint2(pos.xy) - uint2(u.rect[0], u.rect[1]);
    return at.y * u.rect[2] + at.x;
}

fragment float4 upload_mask_fs(
    float4 pos                  [[position]],
    constant UploadUniforms &u  [[buffer(0)]],
    device const uchar *bytes   [[buffer(1)]]
) {
    return float4(float(bytes[u.offset + upload_texel(pos, u)]) / 255.0f);
}

fragment float4 upload_fs(
    float4 pos                  [[position]],
    constant UploadUniforms &u  [[buffer(0)]],
    device const uchar *bytes   [[buffer(1)]]
) {
    device const uchar *bgra = bytes + u.offset + upload_texel(pos, u) * 4u;
    return float4(float(bgra[2]), float(bgra[1]), float(bgra[0]), float(bgra[3])) / 255.0f;
}

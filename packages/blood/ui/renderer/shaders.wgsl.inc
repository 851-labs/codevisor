// The shaders of ../mac/shaders.metal.inc for wgpu, function by function under the same names, so that a change there is
// easy to repeat here. The comments there say why something is as it is; those here say what differs.
//
// The optics of glass are a port of the Liquid Glass of ZeroKit (github.com/OskarGroth/ZeroKit).
// Copyright (c) 2026 Oskar Groth / Cindori, MIT License: THIRD_PARTY_NOTICES.md.
enable dual_source_blending;

struct Frame {
    viewport_pt: vec2f,
    scale: f32,
    frame_ix: u32,
    target_px: vec2f,
    proj_px: vec2f,
}
// Two halves in a u32. The fields have the places of ui_types.h.
struct Quad {
    rect: vec4f, clip: vec4f, kind: u32, flags: u32,
    radii: vec2u, border: vec2u, fill: vec2u, second_ink: vec2u, shadow: vec2u,
}
struct Glyph { pos: vec2f, color: vec2u, size: u32, uv_pos: u32, uv_size: u32, clip_ix: u32 }
struct Stroke { ctrl: vec4f, end_w: vec4f, arc: vec2u, ink: vec2u, info: vec4u }
struct Tri { a: vec2f, b: vec2f, c: vec2f, ink_a: vec2u, ink_b: vec2u, ink_c: vec2u, info: vec4u }
struct Image { rect: vec4f, clip: vec4f, uv: vec4f, tint: vec2u, image: u32, flags: u32 }
struct Clip { rect: vec4f, radii: vec4f, bend: vec4f, fade: vec4f }
struct FilmBox { to: vec4f, origin: vec4f }
// What one draw needs beside its instances. Each kind of draw reads some of it.
struct Draw {
    box: vec4f,
    // Where a point of the window is on the sheet of a film or on the sharp copy, and the same for what lies under.
    place: vec4f,
    under_place: vec4f,
    look: vec4f,
    count: vec4u,
    ix: array<vec4u, 4>,
    films: array<FilmBox, 16>,
}
struct Watches { size: vec4f, box: array<vec4f, 64> }

@group(0) @binding(0) var<uniform> u: Frame;
@group(0) @binding(1) var<storage, read> clips: array<Clip>;
@group(1) @binding(0) var<storage, read> quads: array<Quad>;
@group(1) @binding(0) var<storage, read> glyphs: array<Glyph>;
@group(1) @binding(0) var<storage, read> strokes: array<Stroke>;
@group(1) @binding(0) var<storage, read> tris: array<Tri>;
@group(1) @binding(0) var<storage, read> images: array<Image>;
@group(2) @binding(0) var tex: texture_2d<f32>;
@group(2) @binding(1) var near_tex: texture_2d<f32>;
@group(2) @binding(2) var sharp_tex: texture_2d<f32>;
@group(2) @binding(3) var under_tex: texture_2d<f32>;
@group(2) @binding(4) var linear_s: sampler;
@group(2) @binding(5) var nearest_s: sampler;
@group(3) @binding(0) var<uniform> d: Draw;
@group(3) @binding(0) var<uniform> watches: Watches;

struct QuadFOut {
    @location(0) @blend_src(0) color: vec4f,
    @location(0) @blend_src(1) mask: vec4f,
}

// As unpack2x16float, which an old driver for computers without a GPU lacks. What is too small for the usual form is 0.
fn half2(v: u32) -> vec2f {
    let half = vec2u(v & 0xffffu, v >> 16u);
    let size = bitcast<vec2f>((half & vec2u(0x7fffu)) << vec2u(13u)) * bitcast<f32>(0x77800000u);
    return select(size, -size, (half & vec2u(0x8000u)) != vec2u(0u));
}
fn half4(v: vec2u) -> vec4f { return vec4f(half2(v.x), half2(v.y)); }
fn sat(v: f32) -> f32 { return clamp(v, 0.0, 1.0); }
fn sat3(v: vec3f) -> vec3f { return clamp(v, vec3f(0.0), vec3f(1.0)); }

fn txb_srgb_encode(l: f32) -> f32 {
    return select(1.055 * pow(max(l, 0.0031308), 1.0 / 2.4) - 0.055, l * 12.92, l <= 0.0031308);
}

fn to_target(c: vec4f) -> vec4f {
    if (c.a <= 0.0) { return c; }
    let l = c.rgb / c.a;
    return vec4f(vec3f(txb_srgb_encode(l.r), txb_srgb_encode(l.g), txb_srgb_encode(l.b)) * c.a, c.a);
}

fn vibrant_ink(color: vec4f) -> vec4f {
    let c = to_target(color);
    return vec4f(select(c.rgb, c.a - c.rgb, color.g < 0.2 * color.a), 0.0);
}

fn quad_over(c: vec4f) -> QuadFOut { return QuadFOut(c, vec4f(0.0, 0.0, 0.0, c.a)); }

fn to_ndc_pt(pt: vec2f, viewport_pt: vec2f) -> vec2f {
    let vp = max(viewport_pt, vec2f(1.0));
    return vec2f((pt.x / vp.x) * 2.0 - 1.0, 1.0 - (pt.y / vp.y) * 2.0);
}

fn frag_pt(pos: vec4f) -> vec2f {
    let s = max(u.scale, 1e-4);
    let vp = max(u.viewport_pt, vec2f(1.0));
    let px = max(u.target_px, vec2f(1.0));
    return select((pos.xy * vp) / px, pos.xy / s, px == vp * s);
}

fn clip_reject(c: vec4f, pt: vec2f) -> bool {
    if (!any(c != vec4f(0.0))) { return false; }
    return !(c.z > 0.0) || !(c.w > 0.0) || pt.x < c.x || pt.x >= c.x + c.z || pt.y < c.y || pt.y >= c.y + c.w;
}

const SMOOTH_REACH: f32 = 1.528665;

fn corner_edge(q: vec2f, r: f32, circle: f32) -> f32 {
    let reach = r * SMOOTH_REACH;
    let into = q + mix(reach, r, circle);
    let a = max(vec2f(0.0), (q + reach) / reach);
    let len = length(a);
    let larger = max(a.x, a.y);
    var slope = 0.0;
    if (larger != 0.0) { slope = sat(min(a.x, a.y) / larger); }
    let bulge = (((-0.926054 * slope + 3.15601) * slope - 3.64122) * slope + 1.26803) * slope + 0.268531;
    let smooth_edge = len + 1.0 - 1.0 / (1.0 - slope * slope * sat(len) * bulge);
    let round_edge = length(max(vec2f(0.0), a * SMOOTH_REACH - 0.528665)) * 0.65416557 + 0.34583443;
    return min(max(into.x, into.y), 0.0) + (mix(smooth_edge, round_edge, circle) - 1.0) * reach;
}

const FAR_FROM_CORNER: f32 = -1e9;

fn clip_corner(v: vec2f, r: f32, bend: f32) -> f32 {
    if (!(bend > 0.0)) {
        if (v.x < r && v.y < r) { return length(r - v) - r; }
        return FAR_FROM_CORNER;
    }
    let whole = floor(bend);
    let own = whole / 64.0;
    let border = max(own - r, 0.0);
    let q = -v - border;
    if (min(v.x, v.y) + border >= own * SMOOTH_REACH) { return FAR_FROM_CORNER; }
    return corner_edge(q, own, bend - whole) + border;
}

fn side_fade(fade: vec4f, x: f32) -> f32 {
    var left = 1.0;
    var right = 1.0;
    if (fade.y > 0.0) { left = sat((x - fade.x) / fade.y); }
    if (fade.w > 0.0) { right = sat((fade.z - x) / fade.w); }
    return left * right;
}

fn clip_radius(r: f32) -> f32 { return select(0.0, r, r > 0.01 && r < 1e9); }

fn clip_coverage(slot: u32, pt: vec2f, aa: f32) -> f32 {
    let cr = clips[slot];
    let c = cr.rect;
    if (!any(c != vec4f(0.0))) { return 1.0; }
    let lo = c.xy;
    let hi = c.xy + c.zw;
    if (!(c.z > 0.0 && c.w > 0.0 && c.z < 1e9 && c.w < 1e9) || !(all(pt >= lo) && all(pt <= hi))) { return 0.0; }
    let tl = clip_radius(cr.radii.x);
    let tr = clip_radius(cr.radii.y);
    let br = clip_radius(cr.radii.z);
    let bl = clip_radius(cr.radii.w);
    let shows = side_fade(cr.fade, pt.x);
    if (max(max(tl, tr), max(br, bl)) <= 0.01) { return select(0.0, shows, all(pt < hi)); }
    let qbox = max(lo - pt, pt - hi);
    var e = length(max(qbox, vec2f(0.0))) + min(max(qbox.x, qbox.y), 0.0);
    if (tl > 0.0) { e = max(e, clip_corner(pt - lo, tl, cr.bend.x)); }
    if (tr > 0.0) { e = max(e, clip_corner(vec2f(hi.x - pt.x, pt.y - lo.y), tr, cr.bend.y)); }
    if (br > 0.0) { e = max(e, clip_corner(hi - pt, br, cr.bend.z)); }
    if (bl > 0.0) { e = max(e, clip_corner(vec2f(pt.x - lo.x, hi.y - pt.y), bl, cr.bend.w)); }
    return clamp(0.5 - e / (2.0 * aa), 0.0, 1.0) * shows;
}

fn poly_erf(x: f32) -> f32 {
    let a = abs(x);
    let t = 1.0 / (1.0 + 0.3275911 * a);
    let y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-a * a);
    return sign(x) * y;
}

fn shadow_rounded_box(p: vec2f, half_size: vec2f, r: f32, sigma: f32, sharp: bool) -> f32 {
    let s = max(sigma * 0.5, 0.5);
    let inv_s = 1.0 / (1.41421356 * s);
    let qa = abs(p);
    if (sharp) {
        let gx = 0.5 * (poly_erf((half_size.x - qa.x) * inv_s) + poly_erf((half_size.x + qa.x) * inv_s));
        let gy = 0.5 * (poly_erf((half_size.y - qa.y) * inv_s) + poly_erf((half_size.y + qa.y) * inv_s));
        return clamp(gx * gy, 0.0, 1.0);
    }
    let rad = clamp(r, 0.0, min(half_size.x, half_size.y));
    let q = qa - (half_size - vec2f(rad));
    let e = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - rad;
    let base = 0.5 * (1.0 - poly_erf(e * inv_s));
    let delta = 3.0 * s * s / (2.0 * max(rad, 1e-3));
    let arc = 0.6666667 * base + 0.3333333 * (0.5 * (1.0 - poly_erf((e + delta) * inv_s)));
    let near_corner = clamp(0.5 + q * (0.5 / s), vec2f(0.0), vec2f(1.0));
    return clamp(mix(base, arc, near_corner.x * near_corner.y), 0.0, 1.0);
}

fn shadow_reach(blur: f32, alpha: f32) -> f32 { return blur * sqrt(0.5 * log(max(alpha * 255.0, 2.0))); }

fn sdf_rrect(p: vec2f, half_size: vec2f, r: f32, squircle: bool) -> f32 {
    let min_half = min(half_size.x, half_size.y);
    let rad = min(r, min_half);
    var q = abs(p) - half_size;
    if (squircle && rad > 0.25) { return corner_edge(q, rad, smoothstep(min_half * 0.65, min_half * 0.98, rad)); }
    q += rad;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - rad;
}

fn quad_corner_radius(p: vec2f, radii: vec4f) -> f32 {
    let pair = select(radii.xw, radii.yz, p.x > 0.0);
    return max(select(pair.x, pair.y, p.y > 0.0), 0.0);
}

fn shadow_corner_radius(sp: vec2f, radii: vec4f, sigma: f32) -> f32 {
    let s = max(sigma * 0.5, 0.5);
    let r = max(radii, vec4f(0.0));
    let tx = smoothstep(-s, s, sp.x);
    return mix(mix(r.x, r.y, tx), mix(r.w, r.z, tx), smoothstep(-s, s, sp.y));
}

fn ign_dither(pixel_pos: vec2f) -> f32 {
    let n = fract(52.9829189 * fract(dot(pixel_pos, vec2f(0.06711056, 0.00583715))));
    return (n - 0.5) / 255.0;
}

fn dithered(pixel_pos: vec2f, premul: vec4f) -> vec4f {
    return vec4f(max(premul.rgb + ign_dither(pixel_pos) * premul.a, vec3f(0.0)), premul.a);
}

// The corner that a vertex of two triangles has, 0 or 1 on each axis.
fn corner_of(vid: u32) -> vec2f {
    let x = array<f32, 6>(0.0, 1.0, 0.0, 1.0, 1.0, 0.0);
    let y = array<f32, 6>(0.0, 0.0, 1.0, 0.0, 1.0, 1.0);
    return vec2f(x[vid], y[vid]);
}

struct InstOut {
    @builtin(position) pos: vec4f,
    @location(0) @interpolate(flat) iid: u32,
}

@vertex fn quad_vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> InstOut {
    let q = quads[iid];
    let shadow = half4(q.shadow);
    var pad = 1.5;
    if (q.kind == 0u && shadow.x > 0.01 && shadow.w > 0.001) { pad = shadow_reach(shadow.x, shadow.w) + abs(shadow.y) + 2.0; }
    var pt = q.rect.xy - pad + (q.rect.zw + 2.0 * pad) * corner_of(vid);
    if (q.kind == 6u || (q.kind == 0u && (q.flags & 16u) != 0u)) { pt = q.rect.xy - pad; }
    return InstOut(vec4f(to_ndc_pt(pt, u.viewport_pt), 0.0, 1.0), iid);
}

@fragment fn quad_fs(in: InstOut) -> QuadFOut {
    let q = quads[in.iid];
    let radii = half4(q.radii);
    let border = half4(q.border);
    let fill_ink = half4(q.fill);
    let second = half4(q.second_ink);
    let shadow = half4(q.shadow);
    let pt = frag_pt(in.pos);
    let aa = 0.5 / max(u.scale, 1.0);
    var clip_cov = 1.0;
    if ((q.flags & 32u) != 0u) {
        let slot = q.flags >> 16u;
        if (slot >= 16384u) { discard; }
        clip_cov = clip_coverage(slot, pt, aa);
        if (clip_cov <= 0.0005) { discard; }
    } else if (clip_reject(q.clip, pt)) {
        discard;
    }

    let fill = to_target(fill_ink);
    let ink2 = to_target(second);
    let half_sz = q.rect.zw * 0.5;
    let p = pt - (q.rect.xy + half_sz);
    let rad = quad_corner_radius(p, radii);
    let max_rad = max(max(radii.x, radii.y), max(radii.z, radii.w));
    let squircle = (q.flags & 1u) != 0u;
    let e = sdf_rrect(p, half_sz, rad, squircle);
    var fill_cov = clamp(0.5 - e / (2.0 * aa), 0.0, 1.0);
    if (max_rad <= 0.01) { fill_cov = select(0.0, 1.0, all(pt >= q.rect.xy) && all(pt < q.rect.xy + q.rect.zw)); }

    if (q.kind == 4u) {
        let ur = p / max(half_sz, vec2f(1e-4));
        let d2 = dot(ur, ur);
        if (d2 >= 1.0) { discard; }
        let sigma = select(0.45, shadow.x, shadow.x > 0.01);
        let k = 0.5 / (sigma * sigma);
        let edge = exp(-k);
        let fall = clamp((exp(-k * d2) - edge) / max(1.0 - edge, 1e-5), 0.0, 1.0) * (1.0 - d2);
        let glow = fill * (fall * clip_cov);
        if (glow.a <= 0.0005) { discard; }
        return quad_over(dithered(in.pos.xy, glow));
    }

    if (q.kind == 2u || q.kind == 3u) {
        if (fill_cov <= 0.0005) { discard; }
        let inset = max(-e, 0.0);
        let bw = max(border.x, 0.5);
        let glow_spread = max(border.y, 1.0);
        let k = min(vec2f(max(max_rad * 1.25, 12.0)), max(half_sz * 0.85, vec2f(2.0)));
        let raw_n = exp(-max(half_sz - p, vec2f(0.0)) / k) - exp(-max(half_sz + p, vec2f(0.0)) / k);
        let n = raw_n / sqrt(dot(raw_n, raw_n) + 0.015);
        let top_light = clamp(-n.y, 0.0, 1.0);
        let bot_bounce = clamp(n.y, 0.0, 1.0);
        let diag_tl = pow(clamp(dot(n, normalize(vec2f(-0.65, -0.76))), 0.0, 1.0), 2.1);
        let diag_br = pow(clamp(dot(n, normalize(vec2f(0.65, 0.76))), 0.0, 1.0), 2.4);
        var hi_tint = vec3f(1.0);
        if (second.w > 0.0005) {
            let unpre = sat3(ink2.rgb / max(second.w, 0.0005));
            hi_tint = unpre / max(max(unpre.r, unpre.g), max(unpre.b, 0.001));
        }
        var c = fill * fill_cov;
        if (shadow.z > 0.0005) {
            let wash_span = min(max(q.rect.w, 1.0) / 5.2, 6.0);
            let sheen = exp(-max(pt.y - q.rect.y, 0.0) / wash_span) * shadow.z * fill_cov;
            c = vec4f(c.rgb + hi_tint * sheen, clamp(c.a + sheen * 0.4, 0.0, 1.0));
        }
        if (border.z > 0.0005) {
            let fresnel = exp(-inset / (glow_spread * 0.36)) * fill_cov;
            let dir_w = select(0.72 + 0.28 * top_light + 0.14 * bot_bounce + shadow.y * (0.25 * diag_tl + 0.18 * diag_br),
                0.45 + 0.65 * top_light, q.kind == 3u);
            let g = fresnel * border.z * dir_w;
            let gc = vec4f(hi_tint * g, clamp(g * 0.82, 0.0, 0.88));
            c = gc + c * (1.0 - gc.a);
        }
        let ring = clamp(fill_cov - clamp(0.5 - (e + bw) / (2.0 * aa), 0.0, 1.0), 0.0, 1.0);
        if (ring > 0.0005 && second.w > 0.0005) {
            let rim_w = select(0.45 + 0.55 * top_light + 0.25 * bot_bounce + shadow.x * (0.35 * diag_tl + 0.22 * diag_br),
                0.30 + 0.85 * top_light, q.kind == 3u);
            var bc = ink2 * (ring * rim_w);
            if ((q.flags & 16u) == 0u && border.w > 0.0005) {
                let prism = border.w * ring * (0.35 + 0.65 * (diag_tl + diag_br));
                let disp = vec3f(clamp(-n.x, 0.0, 1.0), clamp(abs(n.y), 0.0, 1.0) * 0.5, clamp(n.x, 0.0, 1.0));
                bc = vec4f(bc.rgb + disp * (prism * 0.35), bc.a);
            }
            c = bc + c * (1.0 - clamp(bc.a, 0.0, 1.0));
        }
        c *= clip_cov;
        if (c.a <= 0.0005) { discard; }
        return quad_over(dithered(in.pos.xy, c));
    }

    if (q.kind == 5u) {
        if (fill_cov <= 0.0005) { discard; }
        if (shadow.z > 0.5) {
            let at = pt - q.rect.xy;
            let dot_c = floor(at / 18.0) * 18.0 + 9.0;
            if (any(dot_c > q.rect.zw - 5.0)) { discard; }
            let cov = clamp(0.5 - (length(at - dot_c) - 0.8) / (2.0 * aa), 0.0, 1.0) * clip_cov;
            if (cov <= 0.0005) { discard; }
            return quad_over(fill * cov);
        }
        let along = clamp((pt - q.rect.xy) / max(q.rect.zw, vec2f(1.0)), vec2f(0.0), vec2f(1.0));
        let grad = mix(fill, ink2, select(along.x, along.y, shadow.x > 0.5));
        var ra = 0.0;
        if (border.x > 0.01 && shadow.y > 0.001) {
            let inner = clamp(0.5 - (e + border.x) / (2.0 * aa), 0.0, 1.0);
            ra = clamp(shadow.y * clamp(fill_cov - inner, 0.0, 1.0), 0.0, 1.0);
        }
        let c = (vec4f(ra) + grad * max(fill_cov - ra, 0.0)) * clip_cov;
        if (c.a <= 0.0005) { discard; }
        return quad_over(dithered(in.pos.xy, c));
    }

    var out_col = vec4f(0.0);
    let has_shadow = shadow.x > 0.01 && shadow.w > 0.001 && fill_cov < 1.0;
    if (has_shadow) {
        let sp = p - vec2f(0.0, shadow.y);
        out_col.a = shadow_rounded_box(sp, half_sz, shadow_corner_radius(sp, radii, shadow.x), shadow.x, max_rad <= 0.01) * shadow.w;
    }
    var bc = vec4f(0.0);
    if (border.x > 0.01 && second.w > 0.001) {
        let inner = clamp(0.5 - (e + border.x) / (2.0 * aa), 0.0, 1.0);
        bc = ink2 * clamp(fill_cov - inner, 0.0, 1.0);
    }
    out_col = bc + fill * max(fill_cov - bc.a, 0.0) + out_col * (1.0 - fill_cov);
    out_col *= clip_cov;
    if (out_col.a <= 0.0005) { discard; }
    if (has_shadow) { out_col = dithered(in.pos.xy, out_col); }
    return quad_over(out_col);
}

// The inside of a large area of one color, which the caller has cut out (plain.inc). Metal has nothing like it.
struct PlainOut {
    @builtin(position) pos: vec4f,
    @location(0) @interpolate(flat) color: vec4f,
}

@vertex fn plain_vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> PlainOut {
    let p = vec2f(f32((vid << 1u) & 2u), f32(vid & 2u));
    let fill = half4(quads[iid].fill);
    // QUAD_CLEAR has the color of an empty window, which needs no change.
    return PlainOut(vec4f(p * 2.0 - 1.0, 0.0, 1.0), select(to_target(fill), fill, quads[iid].kind == 7u));
}

@fragment fn plain_fs(in: PlainOut) -> @location(0) vec4f { return in.color; }

fn cross2(a: vec2f, b: vec2f) -> f32 { return a.x * b.y - a.y * b.x; }

fn tri_edge_cov(e: f32, along: vec2f, sgn: f32, aa: f32, sharp: bool) -> f32 {
    if (!sharp) { return clamp(0.5 + e / (2.0 * aa), 0.0, 1.0); }
    let dir = along * sgn;
    let tl = dir.y < 0.0 || (dir.y == 0.0 && dir.x > 0.0);
    return select(0.0, 1.0, e > 0.0 || (e == 0.0 && tl));
}

@vertex fn tri_vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> InstOut {
    let t = tris[iid];
    let lo = min(t.a, min(t.b, t.c)) - 1.5;
    let hi = max(t.a, max(t.b, t.c)) + 1.5;
    return InstOut(vec4f(to_ndc_pt(mix(lo, hi, corner_of(vid)), u.viewport_pt), 0.0, 1.0), iid);
}

@fragment fn tri_fs(in: InstOut) -> @location(0) vec4f {
    let t = tris[in.iid];
    let pt = frag_pt(in.pos);
    let aa = 0.5 / max(u.scale, 1.0);
    var clip_cov = 1.0;
    if (t.info.x < 16384u) {
        clip_cov = clip_coverage(t.info.x, pt, aa);
        if (clip_cov <= 0.0005) { discard; }
    }
    let e0 = t.b - t.a;
    let e1 = t.c - t.b;
    let e2 = t.a - t.c;
    let area2 = cross2(e0, t.c - t.a);
    if (abs(area2) < 1e-5) { discard; }
    let sgn = select(-1.0, 1.0, area2 >= 0.0);
    let fl = t.info.y;
    let c0 = tri_edge_cov(sgn * cross2(e0, pt - t.a) / max(length(e0), 1e-5), e0, sgn, aa, (fl & 8u) != 0u);
    let c1 = tri_edge_cov(sgn * cross2(e1, pt - t.b) / max(length(e1), 1e-5), e1, sgn, aa, (fl & 16u) != 0u);
    let c2 = tri_edge_cov(sgn * cross2(e2, pt - t.c) / max(length(e2), 1e-5), e2, sgn, aa, (fl & 32u) != 0u);
    let cov = min(c0, min(c1, c2)) * clip_cov;
    if (cov <= 0.0005) { discard; }
    let wa = cross2(e1, pt - t.b) / area2;
    let wc = cross2(e0, pt - t.a) / area2;
    var w = max(vec3f(wa, 1.0 - wa - wc, wc), vec3f(0.0));
    w /= max(w.x + w.y + w.z, 1e-6);
    let c = (to_target(half4(t.ink_a)) * w.x + to_target(half4(t.ink_b)) * w.y + to_target(half4(t.ink_c)) * w.z) * cov;
    if (c.a <= 0.0005) { discard; }
    if (any(t.ink_a != t.ink_b) || any(t.ink_a != t.ink_c)) { return dithered(in.pos.xy, c); }
    return c;
}

struct GlyphVOut {
    @builtin(position) pos: vec4f,
    @location(0) uv: vec2f,
    @location(1) cell: vec2f,
    @location(2) @interpolate(flat) color: vec4f,
    @location(3) @interpolate(flat) clip_ix: u32,
    @location(4) @interpolate(flat) frac_size: vec4f,
    @location(5) @interpolate(flat) uv_rect: vec4f,
}

@vertex fn glyph_vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> GlyphVOut {
    let g = glyphs[iid];
    let px0 = floor(g.pos);
    let frac = g.pos - px0;
    let grow = ceil(frac);
    let sz = half2(g.size);
    let uv0 = half2(g.uv_pos);
    let uvs = half2(g.uv_size);
    let o = corner_of(vid);
    let px = px0 + o * (sz + grow);
    return GlyphVOut(vec4f(to_ndc_pt(px, u.proj_px), 0.0, 1.0), uv0 + o * uvs + o * grow * (uvs / max(sz, vec2f(1e-4))),
        o * (sz + grow), half4(g.color), g.clip_ix, vec4f(frac, sz), vec4f(uv0, uvs));
}

fn glyph_tap(uv: vec2f, lo: vec2f, hi: vec2f) -> vec4f { return textureSampleLevel(tex, nearest_s, clamp(uv, lo, hi), 0.0); }

fn sample_glyph_atlas(in: GlyphVOut) -> vec4f {
    let half_texel = 0.5 / vec2f(textureDimensions(tex));
    let lo = in.uv_rect.xy + half_texel;
    let hi = max(lo, in.uv_rect.xy + in.uv_rect.zw - half_texel);
    let frac = in.frac_size.xy;
    let size = in.frac_size.zw;
    if (all(frac <= vec2f(0.0))) { return glyph_tap(in.uv, lo, hi); }
    let uv_step = in.uv_rect.zw / max(size, vec2f(1e-4));
    let here = in.cell < size;
    let back = in.cell >= vec2f(1.0);
    var c00 = vec4f(0.0);
    var c10 = vec4f(0.0);
    var c01 = vec4f(0.0);
    var c11 = vec4f(0.0);
    if (all(here)) { c00 = glyph_tap(in.uv, lo, hi); }
    if (frac.x > 0.0 && back.x && here.y) { c10 = glyph_tap(in.uv - vec2f(uv_step.x, 0.0), lo, hi); }
    if (frac.y > 0.0 && here.x && back.y) { c01 = glyph_tap(in.uv - vec2f(0.0, uv_step.y), lo, hi); }
    if (all(frac > vec2f(0.0)) && all(back)) { c11 = glyph_tap(in.uv - uv_step, lo, hi); }
    return mix(mix(c00, c10, frac.x), mix(c01, c11, frac.x), frac.y);
}

fn glyph_clip(in: GlyphVOut) -> f32 {
    let slot = in.clip_ix & 0xFFFFu;
    if (slot >= 16384u) { return 1.0; }
    let pt = frag_pt(in.pos);
    var cov = clip_coverage(slot, pt, 0.5 / max(u.scale, 1.0));
    let feather = (in.clip_ix >> 16u) & 0x3FFFu;
    if (feather != 0u) {
        let box = clips[slot].rect;
        cov *= sat(min(pt.y - box.y, box.y + box.w - pt.y) * (64.0 / f32(feather)));
    }
    return cov;
}

@fragment fn glyph_fs(in: GlyphVOut) -> @location(0) vec4f {
    let shows = glyph_clip(in);
    if (shows <= 0.0005) { discard; }
    let cov = sample_glyph_atlas(in).r;
    if (cov <= 0.002) { discard; }
    var ink = to_target(in.color);
    if (in.clip_ix >> 30u == 3u) { ink = vibrant_ink(in.color); }
    return ink * (cov * shows);
}

// The opacity comes as a negative alpha: that is what says the glyph is from the atlas with colors.
@fragment fn color_glyph_fs(in: GlyphVOut) -> @location(0) vec4f {
    let shows = glyph_clip(in) * sat(-in.color.a);
    if (shows <= 0.0005) { discard; }
    let c = sample_glyph_atlas(in);
    if (c.a * shows <= 0.002) { discard; }
    return vec4f(min(c.rgb, vec3f(c.a)), c.a) * shows;
}

@vertex fn stroke_vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> InstOut {
    let s = strokes[iid];
    let pad = s.end_w.z + 2.0;
    var lo = min(s.ctrl.xy, min(s.ctrl.zw, s.end_w.xy)) - pad;
    var hi = max(s.ctrl.xy, max(s.ctrl.zw, s.end_w.xy)) + pad;
    if (s.info.w == 2u) {
        lo = s.ctrl.xy - (s.end_w.x + pad);
        hi = s.ctrl.xy + (s.end_w.x + pad);
    }
    return InstOut(vec4f(to_ndc_pt(mix(lo, hi, corner_of(vid)), u.viewport_pt), 0.0, 1.0), iid);
}

fn bezier_at(p0: vec2f, p1: vec2f, p2: vec2f, t: f32) -> vec2f {
    let m = 1.0 - t;
    return m * m * p0 + 2.0 * m * t * p1 + t * t * p2;
}

fn bezier_t(p: vec2f, p0: vec2f, p1: vec2f, p2: vec2f) -> f32 {
    var t = 0.5;
    for (var i = 0; i < 5; i++) {
        let b = bezier_at(p0, p1, p2, t);
        let db = 2.0 * (1.0 - t) * (p1 - p0) + 2.0 * t * (p2 - p1);
        t = clamp(t - dot(b - p, db) / (dot(db, db) + 1e-5), 0.0, 1.0);
    }
    return t;
}

fn bezier_speed_int(x: f32, d2: f32, eps: f32) -> f32 {
    let r = sqrt(x * x + d2);
    var lt = 0.0;
    if (d2 > eps) { lt = d2 * sign(x) * log(max((abs(x) + r) / sqrt(d2), 1.0)); }
    return 0.5 * (x * r + lt);
}

fn bezier_arc_len(a: vec2f, b: vec2f, t: f32) -> f32 {
    let c2 = dot(a, a);
    let a2 = dot(b, b);
    if (a2 <= 1e-4 * c2) { return t * length(a + (0.5 * t) * b); }
    let sa = sqrt(a2);
    let u0 = dot(a, b) / sa;
    let d2 = max(c2 - u0 * u0, 0.0);
    let eps = 1e-10 * max(c2, a2);
    return max((bezier_speed_int(u0 + sa * t, d2, eps) - bezier_speed_int(u0, d2, eps)) / sa, 0.0);
}

fn bezier_t_for_s(a: vec2f, b: vec2f, total: f32, goal_part: f32) -> f32 {
    if (goal_part <= 0.0 || goal_part >= 1.0 || total <= 1e-6) { return goal_part; }
    let goal = goal_part * total;
    var lo = 0.0;
    var hi = 1.0;
    var t = goal_part;
    for (var i = 0; i < 6; i++) {
        let err = bezier_arc_len(a, b, t) - goal;
        if (abs(err) <= 1e-5 * total) { return t; }
        if (err < 0.0) { lo = t; } else { hi = t; }
        let spd = length(a + t * b);
        var next = 0.5 * (lo + hi);
        if (spd > 1e-5) {
            let cand = t - err / spd;
            if (cand > lo && cand < hi) { next = cand; }
        }
        t = next;
    }
    return t;
}

@fragment fn stroke_fs(in: InstOut) -> @location(0) vec4f {
    let s = strokes[in.iid];
    let arc = half4(s.arc);
    let aa = 0.75 / max(u.scale, 1.0);
    let p = frag_pt(in.pos);
    var clip_cov = 1.0;
    if (s.info.x < 16384u) {
        clip_cov = clip_coverage(s.info.x, p, 0.5 / max(u.scale, 1.0));
        if (clip_cov <= 0.0005) { discard; }
    }
    let hw = s.end_w.z;
    let len = s.end_w.w;
    let s0 = arc.x;
    let s1 = arc.y;
    let feather = arc.z;
    let period = arc.w;
    let dashed = (s.info.z & 16u) != 0u && period > 0.01;
    let is_arc = s.info.w == 2u;
    let p0 = s.ctrl.xy;
    let p1 = s.ctrl.zw;
    let p2 = s.end_w.xy;
    let a0 = s.ctrl.z;
    let sweep = s.ctrl.w - a0;
    var e = 0.0;
    var t = 0.0;
    if (is_arc) {
        let v = p - p0;
        e = abs(length(v) - s.end_w.x);
        var ang = a0;
        if (dot(v, v) >= 1e-12) { ang = atan2(v.y, v.x); }
        // `%` keeps the sign of what is divided, as fmod does.
        var rel = (ang - a0) % 6.2831853;
        if (sweep >= 0.0) {
            if (rel < 0.0) { rel += 6.2831853; }
        } else if (rel > 0.0) {
            rel -= 6.2831853;
        }
        if (sweep != 0.0) { t = rel / sweep; }
    } else {
        t = bezier_t(p, p0, p1, p2);
        e = length(p - bezier_at(p0, p1, p2, t));
    }
    let t_raw = t;
    let ba = p1 - p0;
    let bb = p0 - 2.0 * p1 + p2;
    var use_arc_len = false;
    var bez_total = 0.0;
    if (!is_arc && (s0 > 0.0 || s1 < 1.0 || feather > 0.01 || dashed) && dot(bb, bb) > 1e-4 * dot(ba, ba)) {
        bez_total = bezier_arc_len(ba, bb, 1.0);
        if (bez_total > 1e-6) {
            use_arc_len = true;
            if (t_raw > 0.0 && t_raw < 1.0) { t = clamp(bezier_arc_len(ba, bb, t_raw) / bez_total, 0.0, 1.0); }
        }
    }
    if ((s.info.z & 1u) != 0u) {
        var end0 = vec2f(0.0);
        var end1 = vec2f(0.0);
        if (is_arc) {
            end0 = p0 + s.end_w.x * vec2f(cos(a0 + sweep * s0), sin(a0 + sweep * s0));
            end1 = p0 + s.end_w.x * vec2f(cos(a0 + sweep * s1), sin(a0 + sweep * s1));
        } else {
            var t0 = s0;
            var t1 = s1;
            if (use_arc_len) {
                t0 = bezier_t_for_s(ba, bb, bez_total, s0);
                t1 = bezier_t_for_s(ba, bb, bez_total, s1);
            }
            end0 = bezier_at(p0, p1, p2, t0);
            end1 = bezier_at(p0, p1, p2, t1);
        }
        let d0 = length(p - end0);
        let d1 = length(p - end1);
        let cap_d = min(d0, d1);
        if (t < s0 || t > s1) {
            if (cap_d > hw + aa) { discard; }
            e = cap_d;
            t = select(s1, s0, d0 <= d1);
        } else {
            e = min(e, cap_d);
        }
    } else {
        if (t < s0 || t > s1) { discard; }
        if (!is_arc) {
            if (s0 <= 0.0 && t_raw <= 0.0) {
                let tg = select(p1 - p0, p2 - p0, dot(p1 - p0, p1 - p0) < 1e-8);
                if (dot(p - p0, tg) < 0.0) { discard; }
            }
            if (s1 >= 1.0 && t_raw >= 1.0) {
                let tg = select(p2 - p1, p2 - p0, dot(p2 - p1, p2 - p1) < 1e-8);
                if (dot(p - p2, tg) > 0.0) { discard; }
            }
        }
    }
    let cov = clamp((hw + 0.5 * aa - e) / max(aa, 1e-4), 0.0, 1.0) * clip_cov;
    if (cov <= 0.002) { discard; }
    var fade = 1.0;
    if (feather > 0.01) {
        fade = clamp((t - s0) * max(len * u.scale, 1e-3) / feather, 0.0, 1.0);
        fade = fade * fade;
    }
    if (dashed && fract(t * len / period) > f32(s.info.y) / 255.0) { discard; }
    let c = to_target(half4(s.ink)) * (cov * fade);
    if (c.a <= 0.0005) { discard; }
    if (feather > 0.01) { return dithered(in.pos.xy, c); }
    return c;
}

struct ImageVOut {
    @builtin(position) pos: vec4f,
    @location(0) uv: vec2f,
    @location(1) @interpolate(flat) iid: u32,
}

// Where a point of the unit square lands when the square is laid between four corners: the homography that takes it
// there, with its weight as z. The weight is 1 everywhere unless the picture is tilted.
fn between_corners(o: vec2f, c0: vec2f, c1: vec2f, c2: vec2f, c3: vec2f) -> vec3f {
    let a = c1 - c2;
    let b = c3 - c2;
    let s = c0 - c1 + c2 - c3;
    let det = a.x * b.y - b.x * a.y;
    var gh = vec2f(0.0);
    if (abs(det) > 1e-6) { gh = vec2f(s.x * b.y - b.x * s.y, a.x * s.y - s.x * a.y) / det; }
    let w = 1.0 + gh.x * o.x + gh.y * o.y;
    let p = (c1 - c0 + gh.x * c1) * o.x + (c3 - c0 + gh.y * c3) * o.y + c0;
    return vec3f(p / w, w);
}
// Two fractions of 32512 steps in the bits of a float, x above y.
fn corner_of_bits(bits: f32) -> vec2f {
    let n = bitcast<u32>(bits);
    return vec2f(f32(n >> 16u), f32(n & 0xFFFFu)) / 32512.0;
}

// How much of a pixel is in the part of a laid image that is kept (`keep_code` in gpu/abi.blood).
fn kept_cov(code: f32, uv: vec2f, width: vec2f) -> f32 {
    let a = abs(code);
    if (a < 0.5) { return 1.0; }
    let lies = a > 2.5;
    let beyond = select(uv.x - (a - 1.0), uv.y - (a - 3.0), lies) / max(select(width.x, width.y, lies), 1e-6);
    return saturate(0.5 - select(-beyond, beyond, code > 0.0));
}

// Bit 6 of the flags lays the image between four corners of its rect.
@vertex fn image_vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> ImageVOut {
    let m = images[iid];
    let o = corner_of(vid);
    var at = vec3f(o, 1.0);
    var uv = mix(m.uv.xy, m.uv.zw, o);
    if ((m.flags & 64u) != 0u) {
        at = between_corners(o, corner_of_bits(m.uv.x), corner_of_bits(m.uv.y), corner_of_bits(m.uv.z), corner_of_bits(m.uv.w));
        uv = o;
    }
    return ImageVOut(vec4f(to_ndc_pt(m.rect.xy + at.xy * m.rect.zw, u.viewport_pt) * at.z, 0.0, at.z), uv, iid);
}

@fragment fn image_fs(in: ImageVOut) -> @location(0) vec4f {
    let m = images[in.iid];
    var tint = half4(m.tint);
    // Between corners, the first two numbers are how round the image is. An ellipse keeps them round in perspective.
    let laid = (m.flags & 64u) != 0u;
    let rounding = select(vec2f(0.0), tint.xy, laid);
    let beyond = max(abs(in.uv - 0.5) - (0.5 - rounding), vec2f(0.0)) / max(rounding, vec2f(1e-4));
    let rim = length(beyond) - 1.0;
    let rim_width = max(fwidth(rim), 1e-5);
    let rim_cov = select(1.0, saturate(0.5 - rim / rim_width), rounding.x > 0.0 && rounding.y > 0.0);
    let uv_width = fwidth(in.uv);
    let kept = select(1.0, kept_cov(tint.z, in.uv, uv_width), laid);
    if (laid) { tint = vec4f(tint.w); }
    let pt = frag_pt(in.pos);
    var clip_cov = 1.0;
    if ((m.flags & 32u) != 0u) {
        let slot = m.flags >> 16u;
        if (slot >= 16384u) { discard; }
        clip_cov = clip_coverage(slot, pt, 0.5 / max(u.scale, 1.0));
        if (clip_cov <= 0.0005) { discard; }
    } else if (clip_reject(m.clip, pt)) {
        discard;
    }
    let c = textureSampleLevel(tex, linear_s, in.uv, 0.0);
    let out_col = to_target(vec4f(c.rgb * c.a, c.a) * tint) * clip_cov * rim_cov * kept;
    if (out_col.a <= 0.0005) { discard; }
    return out_col;
}

struct FullscreenVOut {
    @builtin(position) pos: vec4f,
    @location(0) uv: vec2f,
}

@vertex fn vs_fullscreen(@builtin(vertex_index) vid: u32) -> FullscreenVOut {
    let p = vec2f(f32((vid << 1u) & 2u), f32(vid & 2u));
    return FullscreenVOut(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));
}

fn at0(uv: vec2f) -> vec4f { return textureSampleLevel(tex, linear_s, uv, 0.0); }

@fragment fn fs_blur_first(in: FullscreenVOut) -> @location(0) vec4f {
    let h = d.look.xy;
    return 0.25 * (at0(in.uv - h) + at0(in.uv + h) + at0(in.uv + vec2f(h.x, -h.y)) + at0(in.uv + vec2f(-h.x, h.y)));
}

// Beyond its edge a film has nothing. No sampler does that on every GPU, so the weight of the last texel does.
fn at_film(t: texture_2d<f32>, uv: vec2f, lod: f32) -> vec4f {
    let size = vec2f(textureDimensions(t, 0));
    let inside = clamp(uv * size + 0.5, vec2f(0.0), vec2f(1.0)) * clamp((1.0 - uv) * size + 0.5, vec2f(0.0), vec2f(1.0));
    return textureSampleLevel(t, linear_s, uv, lod) * (inside.x * inside.y);
}

@fragment fn fs_blur(in: FullscreenVOut) -> @location(0) vec4f {
    let texel = 1.0 / vec2f(textureDimensions(tex));
    let a = texel * 1.960085;
    let b = texel * 3.920676;
    let uv = in.uv;
    let cross_sum = at0(uv - vec2f(a.x, 0.0)) + at0(uv + vec2f(a.x, 0.0)) + at0(uv - vec2f(0.0, a.y)) + at0(uv + vec2f(0.0, a.y));
    let corners = at0(uv - a) + at0(uv + a) + at0(uv + vec2f(a.x, -a.y)) + at0(uv + vec2f(-a.x, a.y));
    let far = at0(uv - vec2f(b.x, 0.0)) + at0(uv + vec2f(b.x, 0.0)) + at0(uv - vec2f(0.0, b.y)) + at0(uv + vec2f(0.0, b.y));
    return at0(uv) * 0.105497 + cross_sum * 0.090186 + corners * 0.077098 + far * 0.056341;
}

@fragment fn fs_film(in: FullscreenVOut) -> @location(0) vec4f {
    let texel = 1.0 / vec2f(textureDimensions(tex));
    let a = texel * 1.960085;
    let b = texel * 3.920676;
    let uv = in.uv;
    let cross_sum = at_film(tex, uv - vec2f(a.x, 0.0), 0.0) + at_film(tex, uv + vec2f(a.x, 0.0), 0.0)
        + at_film(tex, uv - vec2f(0.0, a.y), 0.0) + at_film(tex, uv + vec2f(0.0, a.y), 0.0);
    let corners = at_film(tex, uv - a, 0.0) + at_film(tex, uv + a, 0.0)
        + at_film(tex, uv + vec2f(a.x, -a.y), 0.0) + at_film(tex, uv + vec2f(-a.x, a.y), 0.0);
    let far = at_film(tex, uv - vec2f(b.x, 0.0), 0.0) + at_film(tex, uv + vec2f(b.x, 0.0), 0.0)
        + at_film(tex, uv - vec2f(0.0, b.y), 0.0) + at_film(tex, uv + vec2f(0.0, b.y), 0.0);
    return at_film(tex, uv, 0.0) * 0.105497 + cross_sum * 0.090186 + corners * 0.077098 + far * 0.056341;
}

// One pixel for each watched piece, by its number, in a row that is read back. Metal writes a buffer from one pixel.
@fragment fn fs_look(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let box = watches.box[u32(pos.x)];
    if (!(box.z > box.x)) { return vec4f(0.0); }
    var light = 0.0;
    for (var k = 0u; k < 32u; k++) {
        let at = (vec2f(f32(k % 8u), f32(k / 8u)) + 0.5) / vec2f(8.0, 4.0);
        let c = at0(mix(box.xy, box.zw, at) / watches.size.xy).rgb;
        light += dot(c * c, vec3f(0.2126, 0.7152, 0.0722));
    }
    return vec4f(sqrt(light / 32.0));
}

struct BoxOut { @builtin(position) pos: vec4f }

@vertex fn vs_glass(@builtin(vertex_index) vid: u32) -> BoxOut {
    let pt = d.box.xy + d.box.zw * vec2f(f32(vid & 1u), f32(vid >> 1u));
    return BoxOut(vec4f(to_ndc_pt(pt, u.viewport_pt), 0.0, 1.0));
}

fn glass_clip(clip: vec4f, flags: u32, pt: vec2f, aa: f32) -> f32 {
    if ((flags & 32u) == 0u) { return select(1.0, 0.0, clip_reject(clip, pt)); }
    let slot = flags >> 16u;
    if (slot < 16384u) { return clip_coverage(slot, pt, aa); }
    return 0.0;
}

struct FilmVOut {
    @builtin(position) pos: vec4f,
    @location(0) pt: vec2f,
    @location(1) @interpolate(flat) origin: vec4f,
}

// `d.box` is the size of the sheet in texels, how many texels to draw around each box, and how many points a texel has.
@vertex fn vs_film(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> FilmVOut {
    let b = d.films[iid];
    let at = b.to.xy - d.box.z + (b.to.zw + 2.0 * d.box.z) * vec2f(f32(vid & 1u), f32(vid >> 1u));
    return FilmVOut(vec4f(to_ndc_pt(at, d.box.xy), 0.0, 1.0), b.origin.xy + (at - b.to.xy) * d.box.w, b.origin);
}

@fragment fn fs_film_first(in: FilmVOut) -> @location(0) vec4f {
    let n = u32(d.look.w);
    var sum = vec4f(0.0);
    for (var i = 0u; i < n * n; i++) {
        let pt = in.pt + d.look.z * ((vec2f(f32(i % n), f32(i / n)) + 0.5) / f32(n) - 0.5);
        if (any(pt < in.origin.xy) || any(pt >= in.origin.xy + in.origin.zw)) { continue; }
        sum += vec4f(sat3(at0(pt / d.look.xy).rgb), 1.0);
    }
    return sum / f32(n * n);
}

@fragment fn fs_film_wide(in: FilmVOut) -> @location(0) vec4f {
    let size = vec2f(textureDimensions(tex));
    let uv = in.pos.xy / size;
    let along = d.look.xy / size;
    var sum = at_film(tex, uv, 0.0);
    var total = 1.0;
    for (var i = 1.0; i < 24.0; i += 2.0) {
        let a = exp(-i * i / 105.1);
        let b = exp(-(i + 1.0) * (i + 1.0) / 105.1);
        let off = along * (i + b / (a + b));
        sum += (a + b) * (at_film(tex, uv + off, 0.0) + at_film(tex, uv - off, 0.0));
        total += 2.0 * (a + b);
    }
    return sum / total;
}

fn film_level(radius: f32) -> f32 {
    let r = radius * 0.8;
    return log2(select(r, r * 0.5 + 1.0, r < 2.0)) + 0.03;
}

fn film_blur(uv: vec2f, lod: f32) -> vec3f {
    let c = textureSampleLevel(tex, linear_s, uv, lod);
    return c.rgb / max(c.a, 1.0e-3);
}

fn saturated(c: vec3f, by: f32) -> vec3f { return mix(vec3f(dot(c, vec3f(0.2126, 0.7152, 0.0722))), c, by); }

@fragment fn fs_edge(in: BoxOut) -> @location(0) vec4f {
    let q = quads[d.ix[0].x];
    let radii = half4(q.radii);
    let pt = frag_pt(in.pos);
    let aa = 0.5 / max(u.scale, 1.0);
    let half_sz = q.rect.zw * 0.5;
    let p = pt - (q.rect.xy + half_sz);
    let lo = q.rect.xy;
    let hi = q.rect.xy + q.rect.zw;
    var cov = clamp(0.5 - sdf_rrect(p, half_sz, quad_corner_radius(p, radii), (q.flags & 1u) != 0u) / (2.0 * aa), 0.0, 1.0);
    if (all(radii <= vec4f(0.01))) { cov = select(0.0, 1.0, all(pt >= lo) && all(pt < hi)); }
    let shown = clamp(half4(q.border).w, 0.0, 1.0);
    var k = cov * shown * glass_clip(q.clip, q.flags, pt, aa);
    if (k <= 0.0005) { discard; }
    var how = vec4f(0.0);
    var tint = vec4f(0.0);
    if (q.kind == 0u) {
        how = half4(q.second_ink);
        tint = to_target(half4(q.fill)) / max(shown, 0.004);
    }
    if (how.x > 1.5) { return vec4f(vec3f(abs(how.z)), 1.0 - how.y) * k; }
    tint.a = sat(tint.a);
    if (!(d.place.z > 0.0)) { return tint * k; }
    let uv = d.place.xy + pt * d.place.zw;
    var c = vec3f(0.0);
    if (how.x > 0.5) {
        let left = how.y > 1.5;
        var far = hi.y - pt.y;
        if (how.y > 0.0) { far = pt.y - lo.y; }
        if (left) { far = pt.x - lo.x; }
        let h = select(q.rect.w, q.rect.z, left);
        let ramp = min(32.0, h * 0.5);
        let t = sat((far - h + 2.0 * ramp) / (2.0 * ramp));
        let mask = 1.0 - (1.0 - how.z) * select(1.0 - 2.0 * (1.0 - t) * (1.0 - t), 2.0 * t * t, t < 0.5);
        let radius = clamp(2.0 + (h - 52.0) / 76.0, 2.0, 2.5);
        let near = film_blur(uv, film_level(2.0 * radius * mask)) * (1.0 - tint.a) + tint.rgb;
        let wide = film_blur(uv, film_level(32.0)) * (1.0 - tint.a) + tint.rgb;
        // Some of the wide blur, more where it is darker or lighter than the narrow one.
        let shade = half4(q.shadow);
        c = mix(near, min(near, wide), shade.x);
        c = mix(c, max(c, wide), shade.y);
        c = mix(c, wide, shade.z);
        c = saturated(c, 1.25) + 0.03;
        if (how.w > 0.0) { k *= 1.0 - smoothstep(h - how.w, h, far); }
    } else {
        c = sat3(saturated(film_blur(uv, 0.0), 1.0 + how.y));
        c = c * (1.0 - tint.a) + tint.rgb;
        c = select(max(c, vec3f(how.z)), min(c, vec3f(-how.z)), how.z < 0.0);
    }
    return vec4f(sat3(c + ign_dither(in.pos.xy)), 1.0) * k;
}

struct GlassEdge { d: f32, away: vec2f }

fn glass_edge(p: vec2f, half_size: vec2f, radius: f32) -> GlassEdge {
    let most = max(min(half_size.x, half_size.y), 0.5);
    let r = clamp(radius, 0.0, most);
    let side = select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0));
    let q = abs(p) - half_size;
    let flat_side = select(vec2f(0.0, 1.0), vec2f(1.0, 0.0), q.x > q.y);
    if (r < 0.25) { return GlassEdge(length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0), flat_side * side); }
    let full = smoothstep(half_size * 0.65, half_size * 0.98, vec2f(r));
    let arc = max(q + r, vec2f(0.0));
    let circle = mix(full.x, full.y, arc.x / max(arc.x + arc.y, 1e-4));
    let c = max(vec2f(0.0), q + r * mix(SMOOTH_REACH, 1.0, max(full.x, full.y)));
    let c_len = length(c);
    var away = flat_side;
    if (c_len > 1e-5) { away = c / c_len; }
    return GlassEdge(corner_edge(q, r, circle), away * side);
}

const GLASS_MERGE: f32 = 16.0;

struct GlassAt {
    d: f32,
    away: vec2f,
    look: vec4f,
    tint: vec4f,
    solid: vec4f,
    half_min: f32,
    card: f32,
    clip: f32,
    slope: vec2f,
    night: f32,
}

fn piece_of(i: u32) -> u32 { return d.ix[i >> 2u][i & 3u]; }

fn glass_piece(pt: vec2f, ix: u32, aa: f32) -> GlassAt {
    let rect = quads[ix].rect;
    let border = half4(quads[ix].border);
    let shadow = half4(quads[ix].shadow);
    let half_size = rect.zw * 0.5;
    let p = pt - (rect.xy + half_size);
    let e = glass_edge(p, half_size, quad_corner_radius(p, half4(quads[ix].radii)));
    let half_min = max(min(half_size.x, half_size.y), 1.0);
    let card = sat((half_min - 32.0) / 48.0);
    let oval = vec2f(p.x, p.y * half_size.x / max(half_size.y, 1.0));
    let oval_len = length(oval);
    var away = e.away;
    if (oval_len > 1e-4) { away = mix(away, oval / oval_len, 0.5 * border.x * sat((half_min - 32.0) * 0.5) * select(0.0, 1.0, shadow.w >= 0.0)); }
    let second = half4(quads[ix].second_ink);
    let tone = u32(shadow.y);
    return GlassAt(e.d, away, border, to_target(half4(quads[ix].fill)), to_target(second), half_min, card,
        glass_clip(quads[ix].clip, quads[ix].flags, pt, aa), vec2f(0.0), select(second.w, f32(tone & 1u), (tone & 2u) != 0u));
}

fn glass_at(pt: vec2f, aa: f32) -> GlassAt {
    var a = glass_piece(pt, piece_of(0u), aa);
    for (var i = 1u; i < d.count.x; i++) {
        let b = glass_piece(pt, piece_of(i), aa);
        let t = sat(0.5 + 0.5 * (a.d - b.d) / GLASS_MERGE);
        a.d = mix(a.d, b.d, t) - GLASS_MERGE * t * (1.0 - t);
        a.away = mix(a.away, b.away, t);
        a.look = mix(a.look, b.look, t);
        a.tint = mix(a.tint, b.tint, t);
        a.solid = mix(a.solid, b.solid, t);
        a.half_min = mix(a.half_min, b.half_min, t);
        a.card = mix(a.card, b.card, t);
        a.clip = mix(a.clip, b.clip, t);
        a.night = mix(a.night, b.night, t);
    }
    a.away /= max(length(a.away), 1e-3);
    return a;
}

fn glass_ripples(pt: vec2f) -> vec2f {
    var turn = vec2f(0.0);
    for (var i = 0u; i < d.count.x; i++) {
        let ix = piece_of(i);
        if ((u32(half4(quads[ix].shadow).y) & 16u) == 0u) { continue; }
        let rect = quads[ix].rect;
        let second = half4(quads[ix].second_ink);
        let age = second.z;
        let from_drop = pt - (rect.xy + rect.zw * 0.5) - second.xy;
        let far = length(from_drop);
        let height = sin(far * 0.24 - age * 17.0) * exp(-age * 2.8 - abs(far - age * 210.0) * 0.024);
        turn += from_drop / max(far, 2.0) * height * 0.24;
    }
    return turn;
}

fn glass_luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

fn glass_level(radius: f32) -> f32 {
    let r = radius * 0.8;
    return log2(select(r, r * 0.5 + 1.0, r < 2.0));
}

fn glass_bend(depth: f32, width: f32, most: f32) -> f32 {
    let t = sat(depth / width);
    return most * (1.0 - sqrt(t * (2.0 - t)));
}

fn glass_press_bright(c: vec3f, amount: f32) -> vec3f {
    let luma = glass_luma(c);
    let k = sat(1.0 - luma * amount);
    return mix(vec3f(luma * k), c * k, 1.0 + 0.3 * (1.0 - k));
}

fn glass_grade(c: vec3f, white: f32, black: f32, color: f32) -> vec3f {
    let luma = glass_luma(c);
    return black + (white - black) * luma + color * (c - luma);
}

fn glass_dim(given: vec3f, frost: f32) -> vec3f {
    let c = sat3(given);
    let light = glass_luma(c * c);
    let knee = 0.07;
    if (light <= knee) { return c; }
    let strong = 1.0 - min(c.r, min(c.g, c.b)) / max(c.r, max(c.g, c.b));
    let most = mix(0.178, 0.11, sat(max(strong, (1.0 - frost) / 0.3)));
    let kept = knee + (most - knee) * (1.0 - exp((knee - light) / (most - knee)));
    return c * sqrt(kept / light);
}

fn glass_press(half_min: f32) -> f32 { return mix(0.4, 0.65, sat((half_min - 32.0) / 20.0)); }

fn glass_tone(c: vec3f, frost: f32, press: f32, dark: bool, plain: bool, flat: bool) -> vec3f {
    var veil = glass_grade(c, 1.081, 0.125, select(mix(1.066, 0.956, smoothstep(0.0, 0.3, frost)), 1.066, plain));
    if (flat) { veil = select(glass_grade(c, 0.95, 0.2, 1.0) * 0.9 + 0.1, glass_grade(c, 0.8, 0.05, 1.0) * 0.95 + 0.05, dark); }
    if (frost <= 0.0) { return veil; }
    var full = vec3f(0.0);
    if (dark) {
        full = glass_grade(glass_press_bright(c, press), 1.125, select(0.125, 0.08, flat), 1.3);
        if (!plain) { full = glass_dim(full, frost); }
    } else {
        full = glass_grade(glass_press_bright(c, 0.06), select(1.03, 0.96, flat), 0.4, 1.2) * 0.8 + 0.2;
    }
    let toned = mix(veil, full, frost);
    if (dark || plain) { return toned; }
    let light = sqrt(glass_luma(toned * toned));
    return mix(toned, vec3f(1.0), max(mix(0.55, 0.51, sat((frost - 0.7) / 0.3)) - light, 0.0) / (1.0 - light) * smoothstep(0.3, 0.7, frost));
}

// How far large glass looks past its edge, at most.
const GLASS_REACH: f32 = 140.0;

// Without the gain of 1.2 that Miso gives it: see glass_shine in ../mac/shaders.metal.inc.
fn glass_shine(c: vec3f, frost: f32) -> vec3f {
    let full = vec3f(dot(c, vec3f(1.1202, -0.1894, -0.0190)), dot(c, vec3f(-0.0563, 0.9871, -0.0191)),
        dot(c, vec3f(-0.0563, -0.1893, 1.1574))) + 0.1471;
    return clamp(mix(1.337 * c - 0.075 * glass_luma(c) + 0.2, full, frost), vec3f(-0.75), vec3f(1.0));
}

// The same over a lens, whose lights were measured without the gain.
fn lens_shine(c: vec3f) -> vec3f { return clamp(1.337 * c - 0.075 * glass_luma(c) + 0.2, vec3f(-0.75), vec3f(1.0)); }

fn glass_fall(x: f32) -> f32 {
    let t = clamp(x, -2.0, 2.0);
    let t2 = t * t;
    return ((((0.00295448 * t2 - 0.0344543) * t2 + 0.168213) * t2 - 0.560546) * t) + 0.5;
}

fn glass_shadow(d: f32, lift: f32, dark: bool) -> f32 {
    let large = sat(2.0 * lift);
    return mix(0.0125, select(0.12, 0.179, dark), large) * max(2.0 * lift, 1.0) * glass_fall(d / mix(4.2426, 24.0, large));
}

fn glass_lit(facing: f32, spread: f32) -> f32 { return sat((facing - spread) / (1.0 - spread)); }

fn glass_tinted(c: vec3f, tint: vec4f, dark: bool) -> vec3f {
    if (tint.a <= 0.001) { return c; }
    let t = tint.rgb / tint.a;
    let strength = smoothstep(0.12, 0.35, max(t.r, max(t.g, t.b)) - min(t.r, min(t.g, t.b)));
    let luma = glass_luma(c);
    let through = sat3(select(t * (0.6 + 0.4 * luma), (0.204 - 0.242 * t) * luma + (1.037 * t - 0.031), dark));
    let cover = sat3(select(0.32 * c + 0.88 * t, 0.28 * c + 0.84 * t, glass_luma(t) >= 0.5));
    return mix(c, mix(mix(t, cover, smoothstep(0.35, 0.75, tint.a)), through, strength), tint.a);
}

// `tex` is the blur of the whole window, and `near_tex` the window with a texel for each point.
// Where the window is clear there is nothing to see, which isn't black: what is there counts alone.
fn glass_seen(uv: vec2f, lod: f32) -> vec3f {
    var c = textureSampleLevel(tex, linear_s, uv, max(lod - 1.0, 0.0));
    if (lod < 1.0) { c = mix(textureSampleLevel(near_tex, linear_s, uv, 0.0), c, max(lod, 0.0)); }
    return c.rgb / max(c.a, 1.0e-3);
}

fn glass_body(pt: vec2f, a: GlassAt, frost: f32, dark: bool, plain: bool, flat: bool) -> vec3f {
    let viewport = max(u.viewport_pt, vec2f(1.0));
    let uv = pt / viewport;
    let away = a.away / viewport;
    let depth = -a.d;
    let deep = 0.8 * a.card;
    let shallow = 0.4 * a.card;
    let inner = -glass_bend(depth, min(20.0, mix(0.72, 0.5, frost) * a.half_min), min(60.0, mix(1.3, 1.0, frost) * a.half_min));
    let outer = glass_bend(depth, clamp(0.4 * a.half_min, 16.0, GLASS_REACH), clamp(0.5 * a.half_min, 16.0, GLASS_REACH));
    let origin = vec2f(inner, outer) - depth;
    var radius = mix(vec2f(deep), vec2f(shallow), clamp((origin + a.half_min) / max(a.half_min - 1.0, 1e-4), vec2f(0.0), vec2f(1.0)));
    radius = mix(mix(vec2f(1.5), vec2f(0.75), clamp((origin + a.half_min) / a.half_min, vec2f(0.0), vec2f(1.0))),
        10.0 * mix(radius, vec2f(0.5), clamp(origin + 1.0, vec2f(0.0), vec2f(1.0))), frost);
    // Flat glass is as blurred at its edge as in its middle, and clear glass is blurred too.
    if (flat) { radius = vec2f(mix(10.0 + 10.0 * sat((a.half_min - 24.0) / 36.0), 4.0 + 4.0 * a.card, frost)); }

    let seen = glass_seen(uv + inner * away, glass_level(radius.x));
    let soft = glass_seen(uv, glass_level(16.0));
    var c = mix(mix(seen, select(max(seen, soft), min(seen, soft), dark), 0.9 * frost), soft, 0.5 * frost);
    if (!flat) { c = mix(c, glass_seen(uv + outer * away, glass_level(radius.y)), 0.6 * frost * sat(a.d + 1.0)); }
    c = glass_tone(c, frost, glass_press(a.half_min), dark, plain, flat);

    let bleed = mix(0.0, select(0.5, 0.8, dark), a.card) * frost;
    if (!flat && bleed > 0.001) {
        let reach = min(0.7 * a.half_min, GLASS_REACH);
        let far = glass_bend(depth, reach, reach);
        var around = glass_seen(uv + far * away, glass_level(reach));
        if (dark) { around = glass_grade(around, 0.5, 0.125, 1.0); } else { around = glass_grade(around, 1.0, 0.9, 1.2); }
        let luma = sat(glass_luma(c));
        let room = select(luma, 1.0 - luma, dark);
        let part = room * room * sat(1.0 - a.d);
        c = mix(c, around, part * part * bleed);
    }
    return c;
}

// `sharp_tex` has every pixel of the places under lenses.
fn at_sharp(at: vec2f) -> vec3f { return textureSampleLevel(sharp_tex, linear_s, at * d.place.zw - d.place.xy, 0.0).rgb; }

fn glass_unblurred(pt: vec2f, a: GlassAt, dark: bool, flat: bool) -> vec3f {
    let at = pt - a.away * glass_bend(max(-a.d, 0.0), 0.55 * a.half_min, 1.1 * a.half_min);
    return glass_tone(at_sharp(at), 1.0, glass_press(a.half_min), dark, true, flat);
}

// The same as in ../mac/shaders.metal.inc.
fn bare_light(depth: f32, px: f32, dark: bool, flat: bool) -> f32 {
    let ring = sat(depth / px + 0.5) * sat((1.0 - depth) / px + 0.5);
    return ring * select(select(0.9, 0.0, flat), select(0.105, 0.135, flat), dark);
}
fn bare_shadow(fallen: f32) -> f32 {
    return 0.0625 * (1.0 - clamp(fallen / 18.0, -1.0, 1.0) * (1.5 - 0.5 * min(fallen * fallen / 324.0, 1.0)));
}

fn glass_draw(dark: bool, pos: vec4f, pt: vec2f, under: vec4f, a: GlassAt, fallen: f32, lanes: vec4f, clear: bool) -> QuadFOut {
    let tone = u32(lanes.y);
    let solid = (tone & 2u) != 0u;
    let contrast = (tone & 4u) != 0u;
    let plain = (u32(lanes.x) >> 10u) != 0u;
    let px = 1.0 / max(u.scale, 1.0);
    let aa = 0.5 * px;
    let frost = a.look.x;
    let press = a.look.y;
    let lift = a.look.z;
    // In a window that isn't active glass is flat: no light, no shadow, and nothing of what lies around it.
    let flat = lanes.w < 0.0;
    let shade = select(lanes.z, 0.0, flat);
    // The glass of macOS 26 has no dark line: `GlassLook.is_outlined`.
    let bare = abs(lanes.w) >= 4.0;
    let shine = select(max(lanes.w, 0.0), 0.0, bare);
    let cov = sat(0.5 - a.d / px);
    let depth = -a.d;

    var face = a.solid.rgb;
    if (!solid && cov > 0.0) {
        if (clear) { face = glass_unblurred(pt, a, dark, flat); } else { face = glass_body(pt + a.slope * 40.0, a, frost, dark, plain, flat); }
        face = sat3(face - a.slope.y * 0.5);
        if (bare) { face = sat3(face - select(select(mix(-0.04, 0.012, sat((a.half_min - 20.0) * 0.25)), -0.032, flat), select(0.09, 0.035, flat), dark) * frost); }
        let ring = fallen / 5.0;
        if (!clear && !flat) { face *= 1.0 - 0.06 * frost * sat(glass_fall(ring * 0.7071) - glass_fall((ring + 0.8) * 0.7071)); }
    }
    if (cov > 0.0) {
        if (solid) { face = face * (1.0 - a.tint.a) + a.tint.rgb; } else { face = glass_tinted(face, a.tint, dark); }
        face = sat3(mix(face, vec3f(1.0), press * select(0.18, 0.12, dark)));
    }

    var line = 0.0;
    if (cov < 1.0 && a.d < 1.0 + aa && !solid && !bare) {
        let spread = mix(0.258819, select(select(-0.275637, 0.258819, dark), -0.5, flat), frost);
        let k = (1.0 - cov) * sat((1.0 - a.d) / px + 0.5);
        let l = glass_lit(a.away.x, spread) * k;
        let r = glass_lit(-a.away.x, spread) * k;
        line = (l / (1.5 - 0.5 * l) + r / (1.5 - 0.5 * r)) * select(min(shine, 1.0), mix(1.0, 1.25, frost), flat);
    }
    var light = 0.0;
    if (!contrast && !solid) {
        let angle = mix(1.396263, 1.570796, sat((a.half_min - 48.0) / 48.0));
        let narrow = cos(angle);
        let wide = cos(angle * 0.65);
        let into = sat(depth / px + 0.5);
        var edge = 0.0;
        if (depth < 1.0) { edge = (1.0 - 0.75 * sat(depth)) * into * sat((1.0 - depth) / px + 0.5); }
        let glow = (1.0 - sat(depth / 8.0)) * into;
        let top = glass_lit(-a.away.y, wide) * glow;
        let bottom = glass_lit(a.away.y, wide) * glow;
        light = shine * ((glass_lit(-a.away.y, narrow) + glass_lit(a.away.y, narrow)) * edge
            + top / (12.3333 - 11.3333 * top) + bottom / (12.3333 - 11.3333 * bottom));
    }

    var shadow = 0.0;
    if (lift > 0.0 || clear) { shadow = sat(glass_shadow(fallen, lift, dark) * shade); }
    if (bare) { shadow = bare_shadow(fallen) * shade; }
    let page = under.rgb * (1.0 - shadow);
    var c = face;
    var hidden = cov;
    if (cov < 1.0) {
        let toned = min(glass_tone(page, frost, glass_press(a.half_min), dark, plain, flat), page);
        c = face * cov + mix(page, toned, line) * (1.0 - cov);
        c = sat3(c * (1.0 - select(0.25, 0.1875, flat) * line * (3.0 - 2.0 * c)));
        // Over nothing the line is a shadow, as dark as it is over white.
        hidden = cov + (1.0 - cov) * min(max(line * mix(0.25, 1.0, under.a), light), 1.0);
    }
    c = sat3(c * (1.0 - light) + glass_shine(c, frost) * light) - page * (1.0 - hidden);
    if (bare && !solid && !contrast) {
        c += (vec3f(hidden) - c) * bare_light(depth, px, dark, flat);
        if (flat && !dark) { c *= 1.0 - 0.097 * sat(depth / px + 0.5) * sat((1.0 - depth) / px + 0.5) * sat((a.half_min - 20.0) * 0.25); }
    }
    if (solid || contrast) {
        let edge = sat(1.0 + (a.d + aa) / max(px, 0.5)) * cov;
        c = mix(c, vec3f(select(0.0, hidden, dark)), edge * select(0.12, 0.7, contrast));
    }
    c = max(c + ign_dither(pos.xy) * hidden, vec3f(0.0));

    let k = a.clip * a.look.w;
    let mask = (1.0 - (1.0 - hidden) * (1.0 - shadow)) * k;
    return QuadFOut(vec4f(c * k, mask), vec4f(0.0, 0.0, 0.0, mask));
}

fn lens_line(c: vec3f, away: vec2f) -> vec3f {
    return c * mix(0.415 + 0.385 * c, 0.11 + 0.57 * c, smoothstep(0.5, 0.87, abs(away.x)));
}

fn lens_seen(pt: vec2f, mid: vec2f, half_size: vec2f, radius: f32, px: f32, whole: bool) -> vec3f {
    let tall = 2.0 * min(half_size.x, half_size.y);
    let e = glass_edge(pt - mid, half_size, radius);
    var at = pt;
    if (e.d < 0.0) {
        at -= e.away * glass_bend(-e.d, 0.1 * tall, 0.15 * tall);
        if (whole) {
            let f = glass_edge(at - mid, half_size, radius);
            at += f.away * glass_bend(max(-f.d, 0.0), tall, 0.25 * tall);
        }
    }
    let c = at_sharp(at);
    return mix(c, lens_line(c, vec2f(0.0)), sat(0.5 + e.d / px));
}

fn lens_shadow(ring_d: f32, strength: f32) -> f32 {
    let ring = ring_d / 4.2426;
    return sat(strength * (glass_fall(ring) - glass_fall(ring + 0.9428)));
}

fn lens_ink(under: vec3f, away: vec2f, dark: bool, contrast: bool) -> vec3f {
    if (contrast) { return vec3f(select(0.0, 0.88, dark)); }
    return lens_line(under, away);
}

fn glass_clear(pos: vec4f, pt: vec2f, under: vec3f, a: GlassAt, ring_d: f32, lanes: vec4f, px: f32) -> QuadFOut {
    let dark = a.night > 0.5;
    let contrast = (u32(lanes.y) & 4u) != 0u;
    let depth = max(-a.d, 0.0);
    let cov = sat(0.5 - a.d / px);
    let by = a.look.x - 4.0;
    var c = under;
    if (cov > 0.0) {
        c = glass_grade(at_sharp(pt - a.away * glass_bend(depth, 0.36 * a.half_min, 0.6 * a.half_min * by)), 0.998, 0.102, 1.005);
        let lit = abs(a.away.y);
        let glow = sat(1.0 - depth / 6.74) * lit;
        let light = 0.407 * glow / (12.3333 - 11.3333 * glow) + 0.149 * lit * sat((1.0 - depth) / px + 0.5);
        c += light * min(lanes.w, 1.0) * (lens_shine(c) - c);
    }
    let line = (1.0 - cov) * sat((1.0 - a.d) / px + 0.5) * by;
    let ink = lens_ink(under, a.away, dark, contrast);
    let shadow = lens_shadow(ring_d, select(0.15, 0.4, dark) * lanes.z * by);
    let hidden = cov + line;
    c = max((sat3(c) * cov + ink * line) * (1.0 - shadow) + ign_dither(pos.xy) * hidden, vec3f(0.0));
    let k = a.clip * a.look.w;
    let mask = (1.0 - (1.0 - hidden) * (1.0 - shadow)) * k;
    return QuadFOut(vec4f(c * k, mask), vec4f(0.0, 0.0, 0.0, mask));
}

fn glass_lens(pos: vec4f, pt: vec2f, under: vec3f, a: GlassAt, ring_d: f32, lanes: vec4f) -> QuadFOut {
    let q = quads[piece_of(0u)];
    let dark = a.night > 0.5;
    let contrast = (u32(lanes.y) & 4u) != 0u;
    let px = 1.0 / max(u.scale, 1.0);
    let depth = max(-a.d, 0.0);
    let cov = sat(0.5 - a.d / px);
    let half_size = q.rect.zw * 0.5;
    let mid = q.rect.xy + half_size;
    let tall = 2.0 * a.half_min;
    let radius = half4(q.radii).x;
    if (a.look.x >= 4.0) { return glass_clear(pos, pt, under, a, ring_d, lanes, px); }
    if (a.look.x >= 2.0) {
        let e = glass_edge(pt - mid, half_size, radius);
        let at = pt + e.away * glass_bend(depth, 0.5 * tall + 2.0, 9.0 * (a.look.x - 2.0));
        let k = a.clip * a.look.w * cov;
        return QuadFOut(vec4f(at_sharp(at) * k, k), vec4f(0.0, 0.0, 0.0, k));
    }
    let whole = a.look.x < 0.5;
    var c = under;
    if (cov > 0.0) {
        c = lens_seen(pt, mid, half_size, radius, px, whole);
        let edge = 1.0 - depth / (0.2 * tall);
        if (edge > 0.0) {
            let apart = 0.062 * tall * vec2f(0.259 * a.away.x - 0.966 * a.away.y, -0.966 * a.away.x - 0.259 * a.away.y);
            var sum = vec3f(0.0);
            var all_parts = vec3f(0.0);
            for (var i = 0; i < 8; i++) {
                let t = (f32(i) - 3.5) * 0.25;
                let part = vec3f(max(t, 0.0), 1.0 - abs(t), max(-t, 0.0));
                sum += part * lens_seen(pt + apart * t, mid, half_size, radius, px, whole);
                all_parts += part;
            }
            c = mix(c, sum / all_parts, edge);
        }
        let lit = abs(a.away.y);
        let glow = sat(1.0 - depth / 8.0) * lit;
        let light = 0.59 * glow / (12.3333 - 11.3333 * glow) + 0.23 * lit * sat((1.0 - depth) / px + 0.5);
        c += light * min(lanes.w, 1.0) * (lens_shine(c) - c);
    }
    let line = (1.0 - cov) * sat((1.0 - a.d) / px + 0.5);
    let ink = lens_ink(under, a.away, dark, contrast);
    let shadow = lens_shadow(ring_d, 0.1 * lanes.z);
    let hidden = cov + line;
    c = max((sat3(c) * cov + ink * line) * (1.0 - shadow) + ign_dither(pos.xy) * hidden, vec3f(0.0));
    let k = a.clip * a.look.w;
    let mask = (1.0 - (1.0 - hidden) * (1.0 - shadow)) * k;
    return QuadFOut(vec4f(c * k, mask), vec4f(0.0, 0.0, 0.0, mask));
}

fn glass_pulled(p: vec2f, half_size: vec2f, pull: vec2f) -> GlassEdge {
    let e = glass_edge(p * pull, half_size * pull, half_size.y);
    let slope = e.away * pull;
    let steep = max(length(slope), 1e-4);
    return GlassEdge(e.d / steep, slope / steep);
}

// Apple's GPUs read what they draw on. Here `under_tex` is a copy of it, taken before this piece.
// One piece with a settled appearance. Use the same edge and lighting as
// the general path without compiling refraction through a moving lens,
// merged outlines, ripples or both ends of a theme transition.
@fragment fn fs_glass_single(in: BoxOut) -> QuadFOut {
    let under = textureLoad(under_tex, vec2i(in.pos.xy) - vec2i(d.under_place.xy), 0);
    let pt = frag_pt(in.pos);
    let aa = 0.5 / max(u.scale, 1.0);
    let ix = piece_of(0u);
    var a = glass_piece(pt, ix, aa);
    if (a.clip * a.look.w <= 0.0005) { discard; }
    a.away /= max(length(a.away), 1e-3);
    a.away = normalize(a.away + vec2f(1e-5, 0.0));
    var fallen = 1e3;
    let lanes = half4(quads[ix].shadow);
    if (a.d < 1.0 || a.look.z > 0.0) { fallen = glass_piece(pt - vec2f(0.0, 8.0), ix, aa).d; }
    return glass_draw(a.night > 0.5, in.pos, pt, under, a, fallen, lanes, false);
}

@fragment fn fs_glass(in: BoxOut) -> QuadFOut {
    let under = textureLoad(under_tex, vec2i(in.pos.xy) - vec2i(d.under_place.xy), 0);
    let pt = frag_pt(in.pos);
    let aa = 0.5 / max(u.scale, 1.0);
    var a = glass_at(pt, aa);
    if (a.clip * a.look.w <= 0.0005) { discard; }
    a.slope = glass_ripples(pt);
    a.away = normalize(a.away + a.slope + vec2f(1e-5, 0.0));
    var fallen = 1e3;
    let lanes = half4(quads[piece_of(0u)].shadow);
    let lens = (u32(lanes.y) & 8u) != 0u;
    if (a.d < 1.0 || lens || a.look.z > 0.0) { fallen = glass_at(pt - vec2f(0.0, 8.0), aa).d; }
    let clear = lens && a.look.x >= 6.0;
    if (clear) {
        a.look.x = 1.0;
    } else if (lens && a.look.x >= 4.0) {
        let q = quads[piece_of(0u)];
        let half_size = q.rect.zw * 0.5;
        let p = pt - q.rect.xy - half_size;
        let pull = vec2f(half_size.y / max(half4(q.radii).x, 0.5), 1.0);
        let e = glass_pulled(p, half_size, pull);
        a.d = e.d;
        a.away = e.away;
        fallen = glass_pulled(p - vec2f(0.0, 8.0), half_size, pull).d;
    }
    if (lens && !clear) { return glass_lens(in.pos, pt, under.rgb, a, fallen, lanes); }
    if (a.night <= 0.0 || a.night >= 1.0) { return glass_draw(a.night > 0.5, in.pos, pt, under, a, fallen, lanes, clear); }
    let day = glass_draw(false, in.pos, pt, under, a, fallen, lanes, clear);
    let night = glass_draw(true, in.pos, pt, under, a, fallen, lanes, clear);
    return QuadFOut(mix(day.color, night.color, a.night), mix(day.mask, night.mask, a.night));
}

// The finished frame, onto the window. `d.look` has the radius of the window's corners in points, the pixels around the
// window, how strong its shadow is, and whether it is dark.
@fragment fn fs_show(in: FullscreenVOut) -> @location(0) vec4f {
    let margin = d.look.y;
    if (d.look.x <= 0.0 && margin <= 0.0) { return textureLoad(tex, vec2i(in.pos.xy), 0); }
    let half_sz = u.viewport_pt * 0.5;
    let p = (in.pos.xy - margin) / u.scale - half_sz;
    let e = sdf_rrect(p, half_sz, d.look.x, true) * u.scale;
    let inside = clamp(0.5 - e, 0.0, 1.0);
    var c = vec4f(0.0);
    if (inside > 0.0) { c = textureLoad(tex, clamp(vec2i(in.pos.xy - margin), vec2i(0), vec2i(u.target_px) - 1), 0); }
    if (e < -1.5) { return c; }
    // A line of light at the edge of a dark window, and one of shade around each.
    let line = clamp(1.0 - abs(e + 0.5), 0.0, 1.0) * 0.14 * d.look.w;
    c = (c * (1.0 - line) + vec4f(line)) * inside;
    if (margin <= 0.0) { return c; }
    let near = max(e / u.scale, 0.0);
    let far = max(sdf_rrect(p - vec2f(0.0, 7.0), half_sz, d.look.x, true), 0.0);
    let to_edge = min(min(in.pos.x, in.pos.y), min(u.target_px.x + 2.0 * margin - in.pos.x, u.target_px.y + 2.0 * margin - in.pos.y));
    let shade = 0.30 * exp(-far * far / 150.0) + 0.12 * exp(-near * near / 10.0);
    let rim = clamp(1.5 - e, 0.0, 1.0) * mix(0.16, 0.5, d.look.w);
    let dim = max(shade * d.look.z * smoothstep(0.0, 6.0 * u.scale, to_edge), rim);
    return c + vec4f(0.0, 0.0, 0.0, dim * (1.0 - inside));
}

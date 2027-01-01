// Glass and blurs: quads that show what was drawn before them. ../mac/glass_mac.inc for wgpu, and included by renderer.c.
//
// The encoder puts them first in their draw band. There the frame ends its pass, blurs all that is drawn so far and goes
// on. When every place that glass can see looks as it did in the last frame, the blurs are kept.
//
// The blur, like the shaders of glass, is from ZeroKit (github.com/OskarGroth/ZeroKit), Copyright (c) 2026
// Oskar Groth / Cindori, MIT License. Every program carries the notice, however it is packaged.
__attribute__((used)) static const char ui_third_party_notices[] = {
#embed "../../THIRD_PARTY_NOTICES.md"
    , 0
};

// How far the shadow of raised glass goes.
#define GLASS_SHADOW 46.0f
#define GLASS_IDLE_FRAMES 60u
// How bright, from 0 to 1, a place has to be for its glass to turn to the light look, and how dark to turn back.
#define GLASS_BRIGHT 0.5f
#define GLASS_DIM    0.4f

// How much of each kind the frame has drawn so far. The base layer comes first in every array.
typedef struct { uint32_t quads, tris, images, strokes, glyphs; } Under;

// What fs_edge does with a frosted quad: second_ink[0].
typedef enum { VEIL_MATERIAL, VEIL_BAR, VEIL_VIBRANT } Veil;

// One draw: a bar, a material, or the pieces of glass that flow together.
typedef struct {
    Box      box; // with room for the shadow
    uint32_t at;  // in the list of glass
    uint32_t n, ix[16];
    bool     liquid;
} Piece;

typedef struct {
    uint32_t n, w, h;
    float    step;          // How many points a texel has.
    FilmBox  box[FILMS];
    int8_t   of[MAX_GLASS]; // The box of a piece of glass in the list, or -1.
} FilmPlan;

static uint32_t lane(const blood_f16x4 *v, uint32_t i) { return (uint32_t)half_at(v, i); }
static uint32_t tone_of(const QuadInst *q) { return lane(&q->shadow, 1); }
static bool is_liquid(const QuadInst *q) { return q->kind == QUAD_LIQUID; }
static bool is_lens(const QuadInst *q) { return is_liquid(q) && (tone_of(q) & 8u); }
static bool is_solid_glass(const QuadInst *q) { return is_liquid(q) && (tone_of(q) & 2u); }
static Veil veil_of(const QuadInst *q) { return q->kind == 0u ? (Veil)lane(&q->second_ink, 0) : VEIL_MATERIAL; }

static bool is_glass(const QuadInst *q) {
    if (!(q->rect[2] > 0.0f) || !(q->rect[3] > 0.0f) || !(half_at(&q->border, 3) > 0.004f)) return false;
    return is_liquid(q) || (q->flags & QUAD_FROST) != 0u;
}

// How far around itself it looks. Large glass takes on the color of what lies around it (glass_body), and a lens has
// nothing from farther out than its rim bends.
static float glass_sight(const QuadInst *q) {
    if (is_solid_glass(q) || !is_liquid(q)) return 0.0f;
    if (is_lens(q)) return 10.0f;
    return fminf(q->rect[2], q->rect[3]) > 40.0f ? 140.0f : 40.0f;
}

// For glass that a frame has no room for.
static void glass_flatten(QuadInst *q) {
    q->flags &= ~QUAD_FROST;
    if (!is_liquid(q)) return;
    uint32_t tone = tone_of(q);
    uint16_t gray = part_to_half(0.9f - 0.87f * half_at(&q->second_ink, 3)), plain[4] = { gray, gray, gray, part_to_half(1.0f) };
    q->kind = 0u;
    q->fill = q->second_ink;
    // Only solid glass has a color of its own. A lens lies over words, which a plain one would hide.
    if (!(tone & 2u)) memcpy(&q->fill, plain, sizeof(plain));
    if (tone & 8u) memset(&q->fill, 0, sizeof(q->fill));
    memset(&q->border, 0, sizeof(q->border));
    memset(&q->shadow, 0, sizeof(q->shadow));
}

static void find_glass(Frame *f, uint32_t n) {
    QuadInst *quads = f->r->quads.items;
    for (uint32_t i = 0; i < n; i++) {
        if (!is_glass(&quads[i])) continue;
        if (f->glass_n < MAX_GLASS) f->glass_ix[f->glass_n++] = i;
        else glass_flatten(&quads[i]);
    }
}

// ------------------------------------------------------------------------------------------------------ Boxes and sums

static bool boxes_meet(Box a, Box b) { return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1; }
static bool box_same(Box a, Box b) { return a.x0 == b.x0 && a.y0 == b.y0 && a.x1 == b.x1 && a.y1 == b.y1; }
static bool box_empty(Box b) { return !(b.x1 > b.x0) || !(b.y1 > b.y0); }
static Box box_grow(Box b, float by) { return (Box){ b.x0 - by, b.y0 - by, b.x1 + by, b.y1 + by }; }
static Box box_join(Box a, Box b) { return (Box){ fminf(a.x0, b.x0), fminf(a.y0, b.y0), fmaxf(a.x1, b.x1), fmaxf(a.y1, b.y1) }; }
static Box rect_box(const blood_f32x4 *r) { return (Box){ (*r)[0], (*r)[1], (*r)[0] + (*r)[2], (*r)[1] + (*r)[3] }; }
static Box in_window(const UiRenderer *r, Box b) {
    return (Box){ fmaxf(b.x0, 0.0f), fmaxf(b.y0, 0.0f), fminf(b.x1, r->width), fminf(b.y1, r->height) };
}

static void sum_add(uint64_t *sum, const void *bytes, size_t len) {
    const uint8_t *at = bytes;
    uint64_t h = *sum;
    for (; len >= 8u; len -= 8u, at += 8u) {
        uint64_t word;
        memcpy(&word, at, 8u);
        h = (h ^ word) * 0x9E3779B97F4A7C15uLL;
        h ^= h >> 32;
    }
    uint64_t rest = len;
    memcpy(&rest, at, len);
    h = (h ^ rest) * 0x9E3779B97F4A7C15uLL;
    *sum = h ^ (h >> 32);
}

// What the clip in `ix` cuts, not where it lies: its number changes with what comes before it. Letters have their soft
// edge and their kind of ink above the number.
static void sum_add_clip(const UiRenderer *r, uint64_t *sum, uint32_t ix) {
    uint32_t at = ix & 0xFFFFu, marks = ix & ~0xFFFFu;
    if (at >= r->clips.capacity) { sum_add(sum, &ix, sizeof(ix)); return; }
    sum_add(sum, &((const ClipRect *)r->clips.items)[at], sizeof(ClipRect));
    sum_add(sum, &marks, sizeof(marks));
}

static float quad_reach(const QuadInst *q) {
    if (is_liquid(q)) return GLASS_SHADOW;
    float alpha = half_at(&q->shadow, 3);
    if (q->kind != 0u || (q->flags & QUAD_FROST) || !(alpha > 0.0f)) return 2.0f;
    return 2.0f + half_at(&q->shadow, 0) * 1.05f * sqrtf(0.5f * logf(fmaxf(alpha * 255.0f, 2.0f))) + fabsf(half_at(&q->shadow, 1));
}

// A number for all that is drawn at `place`.
static uint64_t look_of(const UiRenderer *r, const WGPUColor *clear, Under n, Box place) {
    uint64_t sum = 1u;
    const float window[3] = { r->width, r->height, r->extent.scale };
    sum_add(&sum, window, sizeof(window));
    sum_add(&sum, clear, sizeof(*clear));
    sum_add(&sum, &r->atlas_version, sizeof(r->atlas_version));
    const QuadInst *quads = r->quads.items;
    // Glass down there shows more than what is right under it, and that counts here too.
    for (uint32_t i = n.quads; i > 0u; i--) {
        const QuadInst *q = &quads[i - 1u];
        if (!is_glass(q) || !boxes_meet(box_grow(rect_box(&q->rect), is_liquid(q) ? GLASS_SHADOW : 2.0f), place)) continue;
        place = box_join(place, box_grow(rect_box(&q->rect), glass_sight(q)));
    }
    for (uint32_t i = 0; i < n.quads; i++) {
        if (!boxes_meet(box_grow(rect_box(&quads[i].rect), quad_reach(&quads[i])), place)) continue;
        QuadInst q = quads[i];
        if (q.flags & UI_FLAG_CLIP_INDEX) {
            sum_add_clip(r, &sum, q.flags >> 16u);
            q.flags &= 0xFFFFu;
        }
        q.flags &= ~UI_FLAG_DRAW_BAND_MASK;
        sum_add(&sum, &q, sizeof(q));
    }
    const ImageInst *images = r->images.items;
    for (uint32_t i = 0; i < n.images; i++) {
        if (!boxes_meet(rect_box(&images[i].rect), place)) continue;
        ImageInst image = images[i];
        const ImageSlot *slot = image_of((UiRenderer *)r, image.image);
        uint64_t version = slot ? slot->version : 0u;
        if (image.flags & UI_FLAG_CLIP_INDEX) {
            sum_add_clip(r, &sum, image.flags >> 16u);
            image.flags &= 0xFFFFu;
        }
        image.flags &= ~UI_FLAG_DRAW_BAND_MASK;
        sum_add(&sum, &image, sizeof(image));
        sum_add(&sum, &version, sizeof(version));
    }
    const TriInst *tris = r->tris.items;
    for (uint32_t i = 0; i < n.tris; i++) {
        TriInst t = tris[i];
        Box box = { fminf(t.a[0], fminf(t.b[0], t.c[0])), fminf(t.a[1], fminf(t.b[1], t.c[1])), fmaxf(t.a[0], fmaxf(t.b[0], t.c[0])), fmaxf(t.a[1], fmaxf(t.b[1], t.c[1])) };
        if (!boxes_meet(box_grow(box, 1.0f), place)) continue;
        sum_add_clip(r, &sum, t.meta[0]);
        t.meta[0] = 0u;
        sum_add(&sum, &t, sizeof(t));
    }
    const StrokeInst *strokes = r->strokes.items;
    for (uint32_t i = 0; i < n.strokes; i++) {
        StrokeInst t = strokes[i];
        Box box = { fminf(t.ctrl[0], fminf(t.ctrl[2], t.end_w[0])), fminf(t.ctrl[1], fminf(t.ctrl[3], t.end_w[1])), fmaxf(t.ctrl[0], fmaxf(t.ctrl[2], t.end_w[0])), fmaxf(t.ctrl[1], fmaxf(t.ctrl[3], t.end_w[1])) };
        // An arc can go around its whole circle, whose size only the shader works out. Any arc counts.
        if ((t.meta[3] & 3u) != 2u && !boxes_meet(box_grow(box, t.end_w[2] + 2.0f), place)) continue;
        sum_add_clip(r, &sum, t.meta[0]);
        t.meta[0] = 0u;
        sum_add(&sum, &t, sizeof(t));
    }
    const float scale = r->extent.scale;
    const Box px = { place.x0 * scale, place.y0 * scale, place.x1 * scale, place.y1 * scale };
    const GlyphInst *glyphs = r->glyphs.items;
    for (uint32_t i = 0; i < n.glyphs; i++) {
        GlyphInst g = glyphs[i];
        Box box = { g.pos[0], g.pos[1], g.pos[0] + half_pair_at(&g.size, 0) + 1.0f, g.pos[1] + half_pair_at(&g.size, 1) + 1.0f };
        if (!boxes_meet(box, px)) continue;
        sum_add_clip(r, &sum, g.clip_ix);
        g.clip_ix = 0u;
        sum_add(&sum, &g, sizeof(g));
    }
    return sum;
}

// ------------------------------------------------------------------------------------------------------------ Textures

static void drop_levels(WGPUTextureView level[GLASS_LEVELS]) {
    for (uint32_t i = 0; i < GLASS_LEVELS; i++) {
        if (level[i]) wgpuTextureViewRelease(level[i]);
        level[i] = NULL;
    }
}

static void drop_film(UiRenderer *r, FilmSheet *s) {
    drop_levels(s->level);
    drop_texture(r, &s->texture);
    drop_texture(r, &s->half);
    *s = (FilmSheet){ 0 };
}

static void drop_cut(UiRenderer *r, GlassCut *cut) {
    drop_texture_groups(r);
    drop_levels(cut->level);
    drop_texture(r, &cut->blur);
    drop_texture(r, &cut->near);
    drop_texture(r, &cut->sharp);
    drop_film(r, &cut->bars);
    drop_film(r, &cut->materials);
    *cut = (GlassCut){ 0 };
}

static void release_glass(UiRenderer *r) {
    for (uint32_t i = 0; i < GLASS_CUTS + LENS_CUTS; i++) drop_cut(r, &r->glass.cuts[i]);
    drop_texture(r, &r->glass.under);
    drop_texture(r, &r->glass.seen);
    r->glass.idle_frames = 0u;
}

static void close_glass(UiRenderer *r) {
    release_glass(r);
    for (uint32_t i = 0; i < LOOK_FRAMES; i++) if (r->glass.looks[i].buffer) wgpuBufferRelease(r->glass.looks[i].buffer);
}

// After a frame that didn't reach the GPU: nothing it noted is true.
static void forget_glass(UiRenderer *r) {
    Glass *g = &r->glass;
    for (uint32_t i = 0; i < GLASS_CUTS + LENS_CUTS; i++) g->cuts[i].places = g->cuts[i].bars.n = g->cuts[i].materials.n = 0u;
    if (g->looks[g->look_ix].state == LOOK_MEASURED) g->looks[g->look_ix].state = LOOK_FREE;
}

static void glass_rests(UiRenderer *r, bool used) {
    Glass *g = &r->glass;
    if (used) g->idle_frames = 0u;
    else if ((g->under.tex || g->cuts[0].bars.texture.tex || g->cuts[0].materials.texture.tex) && ++g->idle_frames > GLASS_IDLE_FRAMES) release_glass(r);
}

static bool make_levels(const Texture *t, WGPUTextureView level[GLASS_LEVELS], uint32_t n) {
    for (uint32_t i = 0; i < n; i++) if (!level[i] && !(level[i] = level_view(t, i))) return false;
    return true;
}

// 10 bits a color keep wide blurs smooth, and unlike floats can't hold a value that isn't a number, which the
// levels would spread over all glass.
static bool blur_textures(UiRenderer *r, GlassCut *cut) {
    const WGPUTextureFormat format = WGPUTextureFormat_RGB10A2Unorm;
    const WGPUTextureUsage usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_TextureBinding;
    const uint32_t w = max_u32((uint32_t)r->width / 2u, 1u), h = max_u32((uint32_t)r->height / 2u, 1u);
    if (cut->blur.tex && cut->blur.w == w && cut->blur.h == h) return true;
    drop_levels(cut->level);
    uint32_t levels = 1u;
    while (levels < GLASS_LEVELS && max_u32(w, h) >> levels) levels++;
    cut->levels = levels;
    cut->places = 0u;
    return make_texture(r, &cut->blur, w, h, levels, format, usage) && make_texture(r, &cut->near, w * 2u, h * 2u, 1u, format, usage)
        && make_levels(&cut->blur, cut->level, levels);
}

// ------------------------------------------------------------------------------------------------------------ Passes

// A pass that fills a texture from others. The caller draws and ends it.
static WGPURenderPassEncoder fill_pass(Frame *f, WGPUTextureView to, bool clear, Pipe which, WGPUTextureView from, const void *data, size_t size) {
    UiRenderer *r = f->r;
    const WGPUColor none = { 0 };
    WGPURenderPassEncoder e = start_pass(f->r, f->enc, to, clear ? &none : NULL);
    if (!e) return NULL;
    uint32_t offset = data ? push_draw(r, data, size) : 0u;
    wgpuRenderPassEncoderSetPipeline(e, pipe(r->gpu, which));
    wgpuRenderPassEncoderSetBindGroup(e, 0, r->frame_group, 0, NULL);
    wgpuRenderPassEncoderSetBindGroup(e, 1, r->quads.group, 0, NULL);
    wgpuRenderPassEncoderSetBindGroup(e, 2, texture_group(r, from, NULL, NULL, NULL), 0, NULL);
    wgpuRenderPassEncoderSetBindGroup(e, 3, r->draw_group, 1, &offset);
    return e;
}

static void fill(Frame *f, WGPUTextureView to, Pipe which, WGPUTextureView from, const void *data, size_t size) {
    // All of it is drawn. Clearing costs less than loading what was there.
    WGPURenderPassEncoder e = fill_pass(f, to, true, which, from, data, size);
    if (!e) return;
    draw(f->r, e, 3, 1, 0);
    end_pass(&e);
}

static void copy_from_target(Frame *f, const Texture *to, uint32_t x, uint32_t y, uint32_t to_x, uint32_t to_y, uint32_t w, uint32_t h) {
    WGPUTexelCopyTextureInfo src = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT, dst = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    src.texture = f->r->target.tex;
    src.origin = (WGPUOrigin3D){ x, y, 0 };
    dst.texture = to->tex;
    dst.origin = (WGPUOrigin3D){ to_x, to_y, 0 };
    WGPUExtent3D size = { w, h, 1 };
    wgpuCommandEncoderCopyTextureToTexture(f->enc, &src, &dst, &size);
}

typedef struct { uint32_t x, y, w, h; } Pixels;

// The pixels that a box covers, whole or in part.
static Pixels pixels_of(const UiRenderer *r, Box b) {
    const float across = (float)r->target.w / r->width, down = (float)r->target.h / r->height;
    float x0 = floorf(fmaxf(b.x0 * across, 0.0f)), y0 = floorf(fmaxf(b.y0 * down, 0.0f));
    float x1 = ceilf(fminf(b.x1 * across, (float)r->target.w)), y1 = ceilf(fminf(b.y1 * down, (float)r->target.h));
    if (!(x1 > x0) || !(y1 > y0)) return (Pixels){ 0 };
    return (Pixels){ (uint32_t)x0, (uint32_t)y0, (uint32_t)(x1 - x0), (uint32_t)(y1 - y0) };
}

// A lens bends what is under it but doesn't blur it, so it needs every pixel of that: a copy of where the lenses are.
static void glass_sharp(Frame *f, GlassCut *cut, uint32_t from, uint32_t to) {
    UiRenderer *r = f->r;
    const QuadInst *quads = r->quads.items;
    Box box = { 0 };
    for (uint32_t i = from; i < to; i++) {
        const QuadInst *q = &quads[f->glass_ix[i]];
        if (!is_lens(q)) continue;
        Box one = box_grow(rect_box(&q->rect), 2.0f);
        box = box_empty(box) ? one : box_join(box, one);
    }
    Pixels px = pixels_of(r, box);
    if (!px.w || !make_texture(r, &cut->sharp, px.w, px.h, 1u, TARGET_FORMAT, WGPUTextureUsage_CopyDst | WGPUTextureUsage_TextureBinding)) return;
    copy_from_target(f, &cut->sharp, px.x, px.y, 0, 0, px.w, px.h);
    const float w = (float)px.w, h = (float)px.h;
    cut->sharp_at[0] = (float)px.x / w;
    cut->sharp_at[1] = (float)px.y / h;
    cut->sharp_at[2] = (float)r->target.w / r->width / w;
    cut->sharp_at[3] = (float)r->target.h / r->height / h;
}

static void glass_watches(const Frame *f, uint32_t from, uint32_t to, GlassWatches *w) {
    const QuadInst *quads = f->r->quads.items;
    memset(w, 0, sizeof(*w));
    for (uint32_t i = from; i < to; i++) {
        const QuadInst *q = &quads[f->glass_ix[i]];
        uint32_t slot = is_liquid(q) ? tone_of(q) >> 5u : 0u, group = lane(&q->shadow, 0), known = group >> 8u & 3u;
        if (!slot || slot >= GLASS_SEEN) continue;
        w->box[w->n] = rect_box(&q->rect);
        w->slot[w->n] = slot;
        w->known[w->n] = known == 2u ? GLASS_DARK : known == 1u ? GLASS_LIGHT : GLASS_UNKNOWN;
        w->dark[w->n] = known ? known == 2u : (tone_of(q) & 1u) != 0u;
        w->group[w->n] = group & 255u;
        w->n++;
    }
}

// Measures what the watched pieces lie over, into the next row.
static void glass_look(Frame *f, const GlassCut *cut, const GlassWatches *w) {
    UiRenderer *r = f->r;
    GlassLooks *looks = &r->glass.looks[r->glass.look_ix];
    // The answer to the frame that had this place before. Four frames later it is there.
    while (looks->state == LOOK_COMES && !r->gpu->lost) wgpuDevicePoll(r->gpu->device, true, NULL);
    if (looks->state == LOOK_HERE) take_looks(r);
    if (looks->state == LOOK_FREE) looks->rows = 0u;
    if (looks->rows == LOOK_ROWS || !make_texture(r, &r->glass.seen, GLASS_SEEN, LOOK_ROWS, 1u, WGPUTextureFormat_RGBA8Unorm,
        WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc)) return;
    WatchData data = { .size = { r->width, r->height } };
    for (uint32_t i = 0; i < w->n; i++) memcpy(data.box[w->slot[i]], &w->box[i], sizeof(Box));
    WGPURenderPassEncoder e = fill_pass(f, r->glass.seen.view, false, PIPE_LOOK, cut->level[min_u32(cut->levels - 2u, 2u)], &data, sizeof(data));
    if (!e) return;
    wgpuRenderPassEncoderSetViewport(e, 0.0f, (float)looks->rows, (float)GLASS_SEEN, 1.0f, 0.0f, 1.0f);
    draw(r, e, 3, 1, 0);
    end_pass(&e);
    looks->watches[looks->rows++] = *w;
    looks->state = LOOK_MEASURED;
}

// A single narrow piece has no card bleed (glass_body). Its widest sample has radius 16,
// so it reaches at most level 3 of the half-size chain. Preserve the full-size coordinates:
// clipping the pass instead of resizing it keeps the sample locations and rounding identical.
static void blur_pass(Frame *f, WGPUTextureView to, Pipe which, WGPUTextureView from, const DrawData *data,
                      const Box *area, uint32_t width, uint32_t height) {
    WGPURenderPassEncoder pass = fill_pass(f, to, true, which, from, data, data ? sizeof(*data) : 0);
    if (!pass) return;
    if (area) {
        if (box_empty(*area)) { end_pass(&pass); return; }
        float sx = (float)width / f->r->width, sy = (float)height / f->r->height;
        uint32_t x = (uint32_t)(area->x0 * sx), y = (uint32_t)(area->y0 * sy);
        uint32_t end_x = min_u32(width, (uint32_t)ceilf(area->x1 * sx));
        uint32_t end_y = min_u32(height, (uint32_t)ceilf(area->y1 * sy));
        if (end_x <= x || end_y <= y) { end_pass(&pass); return; }
        wgpuRenderPassEncoderSetScissorRect(pass, x, y, end_x - x, end_y - y);
    }
    draw(f->r, pass, 3, 1, 0);
    end_pass(&pass);
}

// What is under the glass with a texel for each point, which is how AppKit's glass sees it, and its blurs.
static void glass_blur(Frame *f, const GlassCut *cut, const GlassWatches *w, const Box *area, WGPUTextureView source) {
    const UiRenderer *r = f->r;
    DrawData first = { .look = { 0.25f / r->width, 0.25f / r->height } };
    blur_pass(f, cut->near.view, PIPE_BLUR_FIRST, source, &first, area, cut->near.w, cut->near.h);
    uint32_t levels = area ? min_u32(4u, cut->levels) : cut->levels;
    for (uint32_t i = 0; i < levels; i++) {
        blur_pass(f, cut->level[i], PIPE_BLUR, i ? cut->level[i - 1u] : cut->near.view, NULL, area,
                  max_u32(cut->blur.w >> i, 1u), max_u32(cut->blur.h >> i, 1u));
    }
    if (w->n && cut->levels > 1u) glass_look(f, cut, w);
}

// A place on the sheet doesn't depend on what else is there, so a blur looks the same when another box comes or goes.
static void film_plan(const Frame *f, uint32_t from, uint32_t to, Veil kind, FilmPlan *plan) {
    const UiRenderer *r = f->r;
    // Bars start on a texel of the smallest level. The gaps are wider than the blurs reach.
    const uint32_t grid = kind == VEIL_BAR ? 32u : 1u, gap = kind == VEIL_BAR ? 64u : 24u;
    const QuadInst *quads = r->quads.items;
    plan->n = 0u;
    plan->step = kind == VEIL_BAR ? 1.0f : 4.0f;
    plan->w = ((uint32_t)ceilf(floorf(r->width) / plan->step) + 5u * gap + 31u) & ~31u;
    uint32_t x = gap, y = gap, row = 0u;
    for (uint32_t i = from; i < to; i++) {
        const QuadInst *q = &quads[f->glass_ix[i]];
        plan->of[i] = -1;
        if (is_liquid(q) || veil_of(q) != kind || plan->n == FILMS) continue;
        Box box = in_window(r, rect_box(&q->rect));
        if (box_empty(box)) continue;
        uint32_t w = (uint32_t)ceilf((box.x1 - box.x0) / plan->step), h = (uint32_t)ceilf((box.y1 - box.y0) / plan->step);
        if (x > gap && x + w + gap > plan->w) {
            x = gap;
            y = (y + row + gap + grid - 1u) / grid * grid;
            row = 0u;
        }
        if (y + h + gap > 4096u) continue;
        plan->of[i] = (int8_t)plan->n;
        plan->box[plan->n++] = (FilmBox){ { (float)x, (float)y, (float)w, (float)h }, { box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0 } };
        x = (x + w + gap + grid - 1u) / grid * grid;
        row = max_u32(row, h);
    }
    plan->h = (y + row + gap + 31u) & ~31u;
}

static bool film_texture(UiRenderer *r, FilmSheet *s, const FilmPlan *plan, Veil kind) {
    // Floats, because dividing by the alpha needs more than the two bits that the sheet of glass has for it.
    const WGPUTextureFormat format = WGPUTextureFormat_RGBA16Float;
    const WGPUTextureUsage usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_TextureBinding;
    if (s->texture.tex && s->texture.w == plan->w && s->texture.h >= plan->h && s->texture.h <= plan->h * 2u) return true;
    drop_film(r, s);
    if (kind == VEIL_MATERIAL) return make_texture(r, &s->texture, plan->w, plan->h, 1u, format, usage) && make_texture(r, &s->half, plan->w, plan->h, 1u, format, usage);
    return make_texture(r, &s->texture, plan->w, plan->h, GLASS_LEVELS, format, usage) && make_levels(&s->texture, s->level, GLASS_LEVELS);
}

// Whether the sheet has to be drawn again. It takes note of what it will have then.
static bool film_changed(Frame *f, FilmSheet *s, const FilmPlan *plan, Veil kind, Under under) {
    if (!plan->n || !film_texture(f->r, s, plan, kind)) return false;
    bool same = s->n == plan->n;
    for (uint32_t i = 0; i < plan->n; i++) {
        const float *b = plan->box[i].from;
        Box box = { b[0], b[1], b[0] + b[2], b[1] + b[3] };
        uint64_t key = look_of(f->r, &f->clear, under, box);
        same &= s->key[i] == key && box_same(s->box[i], box);
        s->key[i] = key;
        s->box[i] = box;
    }
    s->n = plan->n;
    return !same;
}

static void film_boxes(Frame *f, WGPUTextureView to, Pipe which, WGPUTextureView from, const DrawData *data, uint32_t n) {
    WGPURenderPassEncoder e = fill_pass(f, to, true, which, from, data, sizeof(*data));
    if (!e) return;
    draw(f->r, e, 4, n, 0);
    end_pass(&e);
}

static void film_blur(Frame *f, const FilmSheet *s, const FilmPlan *plan, Veil kind) {
    const UiRenderer *r = f->r;
    DrawData data = {
        .box = { (float)s->texture.w, (float)s->texture.h, 0.0f, plan->step },
        .look = { r->width, r->height, plan->step, plan->step },
    };
    memcpy(data.films, plan->box, plan->n * sizeof(FilmBox));
    film_boxes(f, kind == VEIL_BAR ? s->level[0] : s->texture.view, PIPE_FILM_FIRST, r->target.view, &data, plan->n);
    if (kind == VEIL_BAR) {
        for (uint32_t i = 1; i < GLASS_LEVELS; i++) fill(f, s->level[i], PIPE_FILM, s->level[i - 1u], NULL, 0);
        return;
    }
    // Across, then down. A texel more on each side, so that the last one of the box mixes with one that was drawn.
    data.box[2] = 1.0f;
    data.look[0] = 1.0f;
    data.look[1] = 0.0f;
    film_boxes(f, s->half.view, PIPE_FILM_WIDE, s->texture.view, &data, plan->n);
    data.look[0] = 0.0f;
    data.look[1] = 1.0f;
    film_boxes(f, s->texture.view, PIPE_FILM_WIDE, s->half.view, &data, plan->n);
}

// Whether some of the glass in [from, to) blurs what it shows. Lenses alone need only glass_sharp.
static bool glass_blurs(const Frame *f, uint32_t from, uint32_t to) {
    const QuadInst *quads = f->r->quads.items;
    for (uint32_t i = from; i < to; i++) {
        const QuadInst *q = &quads[f->glass_ix[i]];
        if (is_liquid(q) && !is_solid_glass(q) && (!is_lens(q) || tone_of(q) >> 5u)) return true;
    }
    return false;
}

static bool only_lenses(const Frame *f, uint32_t from, uint32_t to) {
    const QuadInst *quads = f->r->quads.items;
    for (uint32_t i = from; i < to; i++) if (!is_lens(&quads[f->glass_ix[i]])) return false;
    return !glass_blurs(f, from, to);
}

// The places that the glass in [from, to) of the list can see, apart from each other.
static uint32_t glass_places(const Frame *f, uint32_t from, uint32_t to, Box place[GLASS_PLACES]) {
    const QuadInst *quads = f->r->quads.items;
    uint32_t n = 0u;
    for (uint32_t i = from; i < to; i++) {
        const QuadInst *q = &quads[f->glass_ix[i]];
        if (is_solid_glass(q) || !is_liquid(q)) continue;
        Box box = in_window(f->r, box_grow(rect_box(&q->rect), glass_sight(q)));
        if (box_empty(box)) continue;
        for (uint32_t k = 0; k < n;) {
            if (!boxes_meet(place[k], box)) { k++; continue; }
            box = box_join(place[k], box);
            place[k] = place[--n];
            k = 0u;
        }
        if (n == GLASS_PLACES) box = box_join(place[--n], box);
        place[n++] = box;
    }
    return n;
}

// Whether the glass in [from, to) needs its blur anew. The cut takes note of what it will have then.
static bool glass_changed(Frame *f, GlassCut *cut, uint32_t from, uint32_t to, Under under, bool blurs, GlassWatches *w) {
    Box place[GLASS_PLACES];
    uint64_t key[GLASS_PLACES];
    uint32_t n = glass_places(f, from, to, place);
    if (!n || (blurs && !blur_textures(f->r, cut))) return false;
    bool same = true;
    for (uint32_t i = 0; i < n; i++) {
        key[i] = look_of(f->r, &f->clear, under, place[i]);
        bool kept = false;
        for (uint32_t k = 0; k < cut->places; k++) kept |= cut->key[k] == key[i] && box_same(cut->place[k], place[i]);
        same &= kept;
    }
    glass_watches(f, from, to, w);
    uint64_t sum = 1u;
    sum_add(&sum, w, sizeof(*w));
    sum_add(&sum, &blurs, sizeof(blurs));
    uint32_t count = to - from;
    sum_add(&sum, &count, sizeof(count));
    if (same && cut->watched == sum) return false;
    cut->watched = sum;
    memcpy(cut->place, place, n * sizeof(place[0]));
    memcpy(cut->key, key, n * sizeof(key[0]));
    cut->places = n;
    return true;
}

// Makes the blurs for the glass, bars and materials in [from, to), when something changed.
static void glass_prepare(Frame *f, GlassCut *cut, uint32_t from, uint32_t to, Under under, const FilmPlan *bars, const FilmPlan *materials) {
    static _Thread_local GlassWatches w;
    bool blurs = glass_blurs(f, from, to), glass = glass_changed(f, cut, from, to, under, blurs, &w);
    bool bar = film_changed(f, &cut->bars, bars, VEIL_BAR, under);
    bool material = film_changed(f, &cut->materials, materials, VEIL_MATERIAL, under);
    if (!glass && !bar && !material) return;
    end_pass(&f->pass);
    if (bar) film_blur(f, &cut->bars, bars, VEIL_BAR);
    if (material) film_blur(f, &cut->materials, materials, VEIL_MATERIAL);
    if (glass && blurs) {
        const QuadInst *q = &((const QuadInst *)f->r->quads.items)[f->glass_ix[from]];
        bool narrow = to == from + 1u && !is_lens(q) && f->r->width >= 320 && f->r->height >= 240 &&
                       fminf(q->rect[2], q->rect[3]) <= 40.0f;
        // Allow the bend and ripple, bilinear filtering and the four blur steps
        // (at most five source texels each, doubling at every level).
        Box area = in_window(f->r, box_grow(rect_box(&q->rect), 104.0f));
        UiRenderer *r = f->r;
        if (r->page_key && cut->page_key == r->page_key && under.quads == f->page_quads &&
            under.glyphs == f->page_glyphs && !under.images && !under.tris && !under.strokes) {
            if (w.n && cut->levels > 1u) glass_look(f, cut, &w);
        } else {
            cut->page_key = 0;
            glass_blur(f, cut, &w, narrow ? &area : NULL, r->target.view);
        }
    }
    if (glass) glass_sharp(f, cut, from, to);
}

// --------------------------------------------------------------------------------------------------------------- Draws

static uint32_t glass_pieces(const Frame *f, uint32_t from, uint32_t to, Piece pieces[MAX_GLASS]) {
    const QuadInst *quads = f->r->quads.items;
    uint64_t drawn = 0u;
    uint32_t count = 0u;
    for (uint32_t i = from; i < to; i++) {
        if (drawn >> i & 1u) continue;
        const QuadInst *q = &quads[f->glass_ix[i]];
        Piece *p = &pieces[count++];
        *p = (Piece){ .box = rect_box(&q->rect), .at = i, .n = 1u, .ix = { f->glass_ix[i] }, .liquid = is_liquid(q) };
        if (!p->liquid) continue;
        const uint32_t group = lane(&q->shadow, 0) & 255u;
        float lift = half_at(&q->border, 2);
        for (uint32_t k = i + 1u; group && k < to && p->n < 16u; k++) {
            const QuadInst *other = &quads[f->glass_ix[k]];
            if (!is_liquid(other) || (lane(&other->shadow, 0) & 255u) != group || (drawn >> k & 1u)) continue;
            drawn |= 1uLL << k;
            p->ix[p->n++] = f->glass_ix[k];
            p->box = box_join(p->box, rect_box(&other->rect));
            lift = fmaxf(lift, half_at(&other->border, 2));
        }
        if (is_lens(q)) lift = fmaxf(lift, 0.25f);
        p->box = box_grow(p->box, 2.0f + (GLASS_SHADOW - 2.0f) * fminf(2.0f * lift, 1.0f));
    }
    return count;
}

// Copies what lies under the pieces from `at` on, up to the first one that lies over one of them. Returns that one.
static uint32_t copy_under(Frame *f, const Piece *pieces, uint32_t at, uint32_t n) {
    UiRenderer *r = f->r;
    end_pass(&f->pass);
    if (!make_texture(r, &r->glass.under, r->target.w, r->target.h, 1u, TARGET_FORMAT, WGPUTextureUsage_CopyDst | WGPUTextureUsage_TextureBinding)) return n;
    uint32_t end = at;
    for (; end < n; end++) {
        if (!pieces[end].liquid) continue;
        bool over = false;
        for (uint32_t k = at; k < end && !over; k++) over = boxes_meet(pieces[k].box, pieces[end].box);
        if (over) break;
        Pixels px = pixels_of(r, pieces[end].box);
        if (px.w) copy_from_target(f, &r->glass.under, px.x, px.y, px.x, px.y, px.w, px.h);
    }
    return end;
}

static void draw_piece(Frame *f, const GlassCut *cut, const Piece *p, const FilmPlan *bars, const FilmPlan *materials) {
    UiRenderer *r = f->r;
    const QuadInst *q = &((const QuadInst *)r->quads.items)[p->ix[0]];
    DrawData data = { .box = { p->box.x0, p->box.y0, p->box.x1 - p->box.x0, p->box.y1 - p->box.y0 }, .count = { p->n } };
    memcpy(data.ix, p->ix, sizeof(p->ix));
    Pipe which;
    WGPUBindGroup textures = NULL;
    if (p->liquid) {
        const float night = half_at(&q->second_ink, 3);
        const bool ripples = (tone_of(q) & 16u) != 0u;
        const bool settled = is_solid_glass(q) || night <= 0.0f || night >= 1.0f;
        which = p->n == 1u && !is_lens(q) && !ripples && settled ? PIPE_GLASS_SINGLE : PIPE_GLASS;
        memcpy(data.place, cut->sharp_at, sizeof(data.place));
        WGPUTextureView sharp = cut->sharp.view ? cut->sharp.view : cut->near.view;
        textures = texture_group(r, cut->blur.view ? cut->blur.view : sharp, cut->near.view ? cut->near.view : sharp, sharp, r->glass.under.view);
    } else {
        const Veil kind = veil_of(q);
        const FilmPlan *plan = kind == VEIL_BAR ? bars : materials;
        const Texture *sheet = kind == VEIL_BAR ? &cut->bars.texture : &cut->materials.texture;
        which = kind == VEIL_VIBRANT && half_at(&q->second_ink, 2) < 0.0f ? PIPE_EDGE_LESS : PIPE_EDGE;
        if (kind != VEIL_VIBRANT && plan->of[p->at] >= 0 && sheet->view) {
            const FilmBox *b = &plan->box[plan->of[p->at]];
            const float w = (float)sheet->w, h = (float)sheet->h;
            data.place[0] = (b->to[0] - b->from[0] / plan->step) / w;
            data.place[1] = (b->to[1] - b->from[1] / plan->step) / h;
            data.place[2] = 1.0f / (plan->step * w);
            data.place[3] = 1.0f / (plan->step * h);
        }
        textures = texture_group(r, sheet->view, NULL, NULL, NULL);
    }
    WGPURenderPassEncoder pass = window_pass(f);
    if (!pass) return;
    const uint32_t offset = push_draw(r, &data, sizeof(data));
    wgpuRenderPassEncoderSetPipeline(pass, pipe(r->gpu, which));
    wgpuRenderPassEncoderSetBindGroup(pass, 1, r->quads.group, 0, NULL);
    wgpuRenderPassEncoderSetBindGroup(pass, 2, textures, 0, NULL);
    wgpuRenderPassEncoderSetBindGroup(pass, 3, r->draw_group, 1, &offset);
    draw(r, pass, 4, 1, 0);
}

// Draws the glass among the quads [q_from, q_to), which one band has. `under` is what lies under it.
static void draw_glass(Frame *f, uint32_t q_from, uint32_t q_to, Under under) {
    uint32_t from = 0u;
    while (from < f->glass_n && f->glass_ix[from] < q_from) from++;
    uint32_t to = from;
    while (to < f->glass_n && f->glass_ix[to] < q_to) to++;
    if (from == to) return;
    // A cut for lenses alone has no textures as large as the window, so there can be more of them.
    GlassCut *cut = only_lenses(f, from, to) ? &f->r->glass.cuts[GLASS_CUTS + min_u32(f->lenses++, LENS_CUTS - 1u)]
                                             : &f->r->glass.cuts[min_u32(f->cuts++, GLASS_CUTS - 1u)];
    FilmPlan bars, materials;
    film_plan(f, from, to, VEIL_BAR, &bars);
    film_plan(f, from, to, VEIL_MATERIAL, &materials);
    glass_prepare(f, cut, from, to, under, &bars, &materials);
    Piece pieces[MAX_GLASS];
    const uint32_t n = glass_pieces(f, from, to, pieces);
    uint32_t copied = 0u;
    for (uint32_t i = 0; i < n; i++) {
        if (pieces[i].liquid && i >= copied) copied = copy_under(f, pieces, i, n);
        draw_piece(f, cut, &pieces[i], &bars, &materials);
    }
}

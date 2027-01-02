// Glass and blurs: quads that show what was drawn before them. ../mac/glass_mac.inc for wgpu, and included by renderer.c.
//
// The encoder puts them first in their draw band. There the frame ends its pass, blurs what is drawn so far and goes on.
// A blur is only drawn again where its tiles have changed (changes.inc).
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

// What fs_edge does with a frosted quad: second_ink[0].
typedef enum { VEIL_MATERIAL, VEIL_BAR, VEIL_VIBRANT } Veil;

// One draw: a bar, a material, or the pieces of glass that flow together.
typedef struct {
    Box      box; // with room for the shadow
    uint32_t at;  // in the list of glass
    uint32_t n, ix[16];
    bool     liquid;
} Piece;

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

// How far glass draws around itself: the line along its rim, and its shadow (glass_shadow).
static float glass_reach(float lift) { return lift > 0.0f ? 15.0f + (GLASS_SHADOW - 15.0f) * fminf(2.0f * lift, 1.0f) : 2.0f; }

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
    free(cut->seen);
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
    free(r->glass.stops);
    for (uint32_t i = 0; i < LOOK_FRAMES; i++) if (r->glass.looks[i].buffer) wgpuBufferRelease(r->glass.looks[i].buffer);
}

static void forget_glass(UiRenderer *r) {
    Glass *g = &r->glass;
    for (uint32_t i = 0; i < GLASS_CUTS + LENS_CUTS; i++) {
        GlassCut *cut = &g->cuts[i];
        free(cut->seen);
        cut->seen = NULL;
        cut->sharp_key = 0u;
        cut->bars.n = cut->materials.n = 0u;
    }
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
// levels would spread over all glass. But they have two bits for the alpha, and what glass sees is divided by that, so
// it got bright spots at its corners where a window is clear. Such a window takes the floats.
static bool blur_textures(UiRenderer *r, GlassCut *cut) {
    const WGPUTextureFormat format = r->is_clear ? WGPUTextureFormat_RGBA16Float : WGPUTextureFormat_RGB10A2Unorm;
    const WGPUTextureUsage usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_TextureBinding;
    const uint32_t w = max_u32((uint32_t)r->width / 2u, 1u), h = max_u32((uint32_t)r->height / 2u, 1u);
    if (!cut->seen) {
        cut->seen = calloc(r->tiles.n, sizeof(Sums));
        cut->fitting = 0u;
    }
    if (!cut->seen) return false;
    if (cut->blur.tex && cut->blur.w == w && cut->blur.h == h && cut->blur.format == format) return true;
    memset(cut->seen, 0, r->tiles.n * sizeof(Sums));
    cut->fitting = 0u;
    drop_levels(cut->level);
    uint32_t levels = 1u;
    while (levels < GLASS_LEVELS && max_u32(w, h) >> levels) levels++;
    cut->levels = levels;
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

static void copy_pixels(Frame *f, WGPUTexture from, WGPUTexture to, Pixels px, uint32_t to_x, uint32_t to_y) {
    WGPUTexelCopyTextureInfo src = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT, dst = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    src.texture = from;
    src.origin = (WGPUOrigin3D){ px.x, px.y, 0 };
    dst.texture = to;
    dst.origin = (WGPUOrigin3D){ to_x, to_y, 0 };
    WGPUExtent3D size = { px.w, px.h, 1 };
    wgpuCommandEncoderCopyTextureToTexture(f->enc, &src, &dst, &size);
}

// A lens bends what is under it but doesn't blur it, so it needs every pixel of that: a copy of where the lenses are.
static void glass_sharp(Frame *f, GlassCut *cut, Box box) {
    UiRenderer *r = f->r;
    Pixels px = pixels_of(r, box);
    if (!px.w || !make_texture(r, &cut->sharp, px.w, px.h, 1u, TARGET_FORMAT, WGPUTextureUsage_CopyDst | WGPUTextureUsage_TextureBinding)) return;
    copy_pixels(f, r->target.tex, cut->sharp.tex, px, 0, 0);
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

// Places in a texture, from 0 to 1 on both sides.
typedef struct { uint32_t n; Box at[AREAS]; } Shares;

// Draws a texture only at these places, and `reach` texels around them for what it mixes from there. Then they are as
// large as what was drawn. Clipping keeps every sample where it is when all is drawn.
static void blur_pass(Frame *f, WGPUTextureView to, Pipe which, WGPUTextureView from, const DrawData *data, Shares *places,
    float reach_x, float reach_y, uint32_t w, uint32_t h) {
    const Box all = { 0.0f, 0.0f, 1.0f, 1.0f };
    Pixels px[AREAS];
    bool whole = false;
    for (uint32_t i = 0; i < places->n; i++) {
        const Box b = box_meet((Box){ places->at[i].x0 - reach_x, places->at[i].y0 - reach_y, places->at[i].x1 + reach_x, places->at[i].y1 + reach_y }, all);
        px[i].x = (uint32_t)(b.x0 * (float)w);
        px[i].y = (uint32_t)(b.y0 * (float)h);
        px[i].w = min_u32((uint32_t)ceilf(b.x1 * (float)w), w) - px[i].x;
        px[i].h = min_u32((uint32_t)ceilf(b.y1 * (float)h), h) - px[i].y;
        whole |= px[i].w == w && px[i].h == h;
        places->at[i] = (Box){ (float)px[i].x / (float)w, (float)px[i].y / (float)h, (float)(px[i].x + px[i].w) / (float)w, (float)(px[i].y + px[i].h) / (float)h };
    }
    if (whole) *places = (Shares){ 1u, { all } };
    WGPURenderPassEncoder pass = fill_pass(f, to, whole, which, from, data, data ? sizeof(*data) : 0u);
    if (!pass) return;
    for (uint32_t i = 0; i < places->n; i++) {
        if (!whole) only_in(pass, px[i]);
        draw(f->r, pass, 3, 1, 0);
    }
    end_pass(&pass);
}

// What fs_blur mixes lies this many texels away at most.
#define BLUR_REACH 4.5f

static uint32_t level_w(const GlassCut *cut, uint32_t level) { return max_u32(cut->blur.w >> level, 1u); }
static uint32_t level_h(const GlassCut *cut, uint32_t level) { return max_u32(cut->blur.h >> level, 1u); }

// What is under the glass with a texel for each point, which is how AppKit's glass sees it, and its blurs. `behind` is the
// first level that wasn't made from the last `near`.
static void glass_blur(Frame *f, const GlassCut *cut, const Area *fresh, uint32_t levels, uint32_t behind, WGPUTextureView source) {
    const UiRenderer *r = f->r;
    const DrawData first = { .look = { 0.25f / r->width, 0.25f / r->height } };
    const float w = (float)r->target.w, h = (float)r->target.h;
    const bool is_fine = cut->blur.format == WGPUTextureFormat_RGBA16Float;
    const Pipe to_near = is_fine ? PIPE_FINE_BLUR_FIRST : PIPE_BLUR_FIRST, to_level = is_fine ? PIPE_FINE_BLUR : PIPE_BLUR;
    Shares places = { .n = fresh->n };
    for (uint32_t i = 0; i < fresh->n; i++) {
        const Pixels p = fresh->at[i];
        places.at[i] = (Box){ (float)p.x / w, (float)p.y / h, (float)(p.x + p.w) / w, (float)(p.y + p.h) / h };
    }
    if (places.n) blur_pass(f, cut->near.view, to_near, source, &first, &places, 1.0f / (float)cut->near.w, 1.0f / (float)cut->near.h, cut->near.w, cut->near.h);
    for (uint32_t i = 0; i < levels; i++) {
        const float from_w = (float)(i ? level_w(cut, i - 1u) : cut->near.w), from_h = (float)(i ? level_h(cut, i - 1u) : cut->near.h);
        if (i == behind) places = (Shares){ 1u, { { 0.0f, 0.0f, 1.0f, 1.0f } } };
        if (places.n) blur_pass(f, cut->level[i], to_level, i ? cut->level[i - 1u] : cut->near.view, NULL, &places, BLUR_REACH / from_w, BLUR_REACH / from_h, level_w(cut, i), level_h(cut, i));
    }
}

// How far away, in points, the first `levels` can have a color from.
static float blur_reach(const UiRenderer *r, const GlassCut *cut, uint32_t levels) {
    float texel = fmaxf(r->width / (float)cut->near.w, r->height / (float)cut->near.h), reach = 2.0f * texel;
    for (uint32_t i = 0; i < levels; i++) {
        reach += (BLUR_REACH + 1.0f) * texel;
        texel = fmaxf(r->width / (float)level_w(cut, i), r->height / (float)level_h(cut, i));
    }
    return reach + texel;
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
static bool film_changed(Frame *f, FilmSheet *s, const FilmPlan *plan, Veil kind) {
    Tiles *t = &f->r->tiles;
    if (!plan->n || !film_texture(f->r, s, plan, kind)) return false;
    bool same = s->n == plan->n;
    for (uint32_t i = 0; i < plan->n; i++) {
        const float *b = plan->box[i].from;
        const Box box = { b[0], b[1], b[0] + b[2], b[1] + b[3] };
        uint64_t key = sum_of_tiles(t, t->now, tiles_in(f->r, box_grow(box, 2.0f)));
        sum_add(&key, &plan->box[i], sizeof(FilmBox));
        same &= s->key[i] == key;
        s->key[i] = key;
    }
    s->n = plan->n;
    for (uint32_t i = 0; i < plan->n && !same; i++) {
        const float *b = plan->box[i].from;
        mark_tiles(t, t->redraw, tiles_in(f->r, box_grow((Box){ b[0], b[1], b[0] + b[2], b[1] + b[3] }, 2.0f)));
    }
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

// Whether a piece of glass blurs what it shows, or wants to know what it lies over. Other lenses need only glass_sharp.
static bool blurs(const QuadInst *q) { return is_liquid(q) && !is_solid_glass(q) && (!is_lens(q) || tone_of(q) >> 5u); }

static bool is_watched(const QuadInst *q) { return is_liquid(q) && tone_of(q) >> 5u; }

static bool only_lenses(const Frame *f, uint32_t from, uint32_t to) {
    const QuadInst *quads = f->r->quads.items;
    for (uint32_t i = from; i < to; i++) if (!is_lens(&quads[f->glass_ix[i]]) || blurs(&quads[f->glass_ix[i]])) return false;
    return true;
}

// --------------------------------------------------------------------------------------------------- Before the drawing

// Only large glass takes on the color of its surroundings, from the last two levels (glass_body). For the rest 4 are enough.
static uint32_t levels_for(const GlassCut *cut, const QuadInst *q) { return glass_sight(q) > 40.0f ? cut->levels : min_u32(4u, cut->levels); }

// Puts down where `near` has to be drawn again: at least in the tiles that have a mark.
static void plan_fresh(UiRenderer *r, GlassCut *cut, const Sums *now, Area *fresh) {
    Tiles *t = &r->tiles;
    *fresh = area_of(t, t->fresh, 0u);
    for (uint32_t i = 0; i < fresh->n; i++) {
        const TileBox box = tiles_of_pixels(fresh->at[i]);
        // The texels next to these are drawn as well. If those aren't of now either, they become a mix that fits nothing.
        const TileBox around = { (uint16_t)(box.x0 ? box.x0 - 1u : 0u), (uint16_t)(box.y0 ? box.y0 - 1u : 0u),
            (uint16_t)min_u32(box.x1 + 1u, t->across), (uint16_t)min_u32(box.y1 + 1u, t->down) };
        EACH_TILE(t, around, k) if (cut->seen[k] != now[k]) cut->seen[k] = 0u;
    }
    for (uint32_t i = 0; i < fresh->n; i++) {
        EACH_TILE(t, tiles_of_pixels(fresh->at[i]), k) {
            cut->seen[k] = now[k];
            t->redraw[k] = 1u;
        }
    }
}

// Everything that one piece can have a color from.
static TileBox blur_tiles(const UiRenderer *r, const GlassCut *cut, const QuadInst *q) {
    return tiles_in(r, box_grow(rect_box(&q->rect), glass_sight(q) + blur_reach(r, cut, levels_for(cut, q))));
}

static void plan_blur(Frame *f, Stop *s) {
    UiRenderer *r = f->r;
    Tiles *t = &r->tiles;
    GlassCut *cut = s->cut;
    const QuadInst *quads = r->quads.items;
    bool any = false, stale = false;
    for (uint32_t i = s->from; i < s->to && !any; i++) any = blurs(&quads[f->glass_ix[i]]);
    if (!any || !blur_textures(r, cut)) return;
    for (uint32_t i = s->from; i < s->to; i++) {
        const QuadInst *q = &quads[f->glass_ix[i]];
        if (!blurs(q) && !is_watched(q)) continue;
        s->levels = max_u32(s->levels, levels_for(cut, q));
        const TileBox near = tiles_in(r, box_grow(rect_box(&q->rect), glass_sight(q)));
        EACH_TILE(t, near, k) stale |= cut->seen[k] != t->now[k];
    }
    s->behind = cut->fitting;
    if (stale) {
        memset(t->fresh, 0, t->n);
        for (uint32_t i = s->from; i < s->to; i++) {
            const QuadInst *q = &quads[f->glass_ix[i]];
            if (!blurs(q) && !is_watched(q)) continue;
            const TileBox far = blur_tiles(r, cut, q);
            EACH_TILE(t, far, k) if (cut->seen[k] != t->now[k]) t->fresh[k] = 1u;
        }
        plan_fresh(r, cut, t->now, &s->fresh);
        cut->fitting = s->levels;
    }
    cut->fitting = max_u32(cut->fitting, s->levels);
    glass_watches(f, s->from, s->to, &s->watches);
    uint64_t watched = 1u;
    sum_add(&watched, &s->watches, sizeof(s->watches));
    s->looks = s->watches.n && cut->levels > 1u && (stale || cut->watched != watched);
    cut->watched = watched;
}

static Box lenses_box(const Frame *f, const Stop *s) {
    const QuadInst *quads = f->r->quads.items;
    Box box = { 0 };
    for (uint32_t i = s->from; i < s->to; i++) {
        const QuadInst *q = &quads[f->glass_ix[i]];
        if (!is_lens(q)) continue;
        const Box one = box_grow(rect_box(&q->rect), 2.0f);
        box = box_empty(box) ? one : box_join(box, one);
    }
    return box;
}

static void plan_sharp(Frame *f, Stop *s) {
    Tiles *t = &f->r->tiles;
    const Box box = lenses_box(f, s);
    if (box_empty(box)) return;
    const TileBox tiles = tiles_in(f->r, box_grow(box, 1.0f));
    uint64_t key = sum_of_tiles(t, t->now, tiles);
    sum_add(&key, &box, sizeof(box));
    s->sharp = key != s->cut->sharp_key;
    s->cut->sharp_key = key;
    if (s->sharp) mark_tiles(t, t->redraw, tiles);
}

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
        if (is_lens(q)) lift = fmaxf(lift, 0.15f);
        p->box = box_grow(p->box, glass_reach(lift));
    }
    return count;
}

// Notes the glass among the quads [q_from, q_to), which one band has, and what has to happen before it is drawn.
static void plan_glass(Frame *f, uint32_t q_from, uint32_t q_to) {
    UiRenderer *r = f->r;
    uint32_t from = 0u;
    while (from < f->glass_n && f->glass_ix[from] < q_from) from++;
    uint32_t to = from;
    while (to < f->glass_n && f->glass_ix[to] < q_to) to++;
    if (from == to) return;
    Stop *s = &r->glass.stops[f->stop_n++];
    memset(s, 0, sizeof(*s));
    s->from = from;
    s->to = to;
    // A cut for lenses alone has no textures as large as the window, so there can be more of them.
    s->cut = only_lenses(f, from, to) ? &r->glass.cuts[GLASS_CUTS + min_u32(f->lenses++, LENS_CUTS - 1u)]
                                      : &r->glass.cuts[min_u32(f->cuts++, GLASS_CUTS - 1u)];
    film_plan(f, from, to, VEIL_BAR, &s->bars);
    film_plan(f, from, to, VEIL_MATERIAL, &s->materials);
    s->bar = film_changed(f, &s->cut->bars, &s->bars, VEIL_BAR);
    s->material = film_changed(f, &s->cut->materials, &s->materials, VEIL_MATERIAL);
    plan_blur(f, s);
    plan_sharp(f, s);
    Piece pieces[MAX_GLASS];
    const QuadInst *quads = r->quads.items;
    for (uint32_t i = 0, n = glass_pieces(f, from, to, pieces); i < n; i++) {
        const Piece *p = &pieces[i];
        uint64_t sum = 1u;
        for (uint32_t k = 0; k < p->n; k++) {
            const QuadInst *q = &quads[p->ix[k]];
            Box unused = { 0 };
            uint64_t part = quad_sum(f, q, &unused);
            if (is_lens(q)) part ^= s->cut->sharp_key;
            else if (blurs(q) && s->cut->seen) part ^= sum_of_tiles(&r->tiles, s->cut->seen, blur_tiles(r, s->cut, q));
            sum_add(&sum, &part, sizeof(part));
        }
        if (!p->liquid && s->bars.of[p->at] >= 0) sum ^= s->cut->bars.key[s->bars.of[p->at]];
        if (!p->liquid && s->materials.of[p->at] >= 0) sum ^= s->cut->materials.key[s->materials.of[p->at]];
        note(&r->tiles, tiles_in(r, p->box), sum);
    }
}

static bool stop_has_work(const Stop *s) { return s->fresh.n || s->behind < s->levels || s->bar || s->material || s->sharp || s->looks; }

// --------------------------------------------------------------------------------------------------------------- Draws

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
        for (uint32_t i = 0; i < f->area.n; i++) {
            const Pixels px = pixels_meet(f->area.at[i], pixels_of(r, pieces[end].box));
            if (px.w) copy_pixels(f, r->target.tex, r->glass.under.tex, px, px.x, px.y);
        }
    }
    return end;
}

static void draw_piece(Frame *f, const Stop *s, const Piece *p) {
    UiRenderer *r = f->r;
    const GlassCut *cut = s->cut;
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
        const FilmPlan *plan = kind == VEIL_BAR ? &s->bars : &s->materials;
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
    for (uint32_t i = 0; i < f->area.n; i++) {
        if (!pixels_meet(f->area.at[i], pixels_of(r, p->box)).w) continue;
        only_in(pass, f->area.at[i]);
        draw(r, pass, 4, 1, 0);
    }
}

// Draws the glass of one band, as plan_glass has found it.
static void draw_glass(Frame *f, uint32_t q_to) {
    UiRenderer *r = f->r;
    if (f->stop == f->stop_n || f->glass_ix[r->glass.stops[f->stop].from] >= q_to) return;
    const Stop *s = &r->glass.stops[f->stop++];
    if (stop_has_work(s)) end_pass(&f->pass);
    if (s->bar) film_blur(f, &s->cut->bars, &s->bars, VEIL_BAR);
    if (s->material) film_blur(f, &s->cut->materials, &s->materials, VEIL_MATERIAL);
    if (s->fresh.n || s->behind < s->levels) glass_blur(f, s->cut, &s->fresh, s->levels, s->behind, r->target.view);
    if (s->looks) glass_look(f, s->cut, &s->watches);
    if (s->sharp) glass_sharp(f, s->cut, lenses_box(f, s));
    Piece pieces[MAX_GLASS];
    uint32_t n = 0u, copied = 0u;
    for (uint32_t i = 0, all = glass_pieces(f, s->from, s->to, pieces); i < all; i++) {
        bool again = false;
        for (uint32_t k = 0; k < f->area.n && !again; k++) again = pixels_meet(f->area.at[k], pixels_of(r, pieces[i].box)).w != 0u;
        if (again) pieces[n++] = pieces[i];
    }
    for (uint32_t i = 0; i < n; i++) {
        if (pieces[i].liquid && i >= copied) copied = copy_under(f, pieces, i, n);
        draw_piece(f, s, &pieces[i]);
    }
}

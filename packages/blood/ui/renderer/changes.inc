// What looks different from the last frame. Included by renderer.c.
//
// The window is cut into tiles, and each has a number that sums up what is drawn there. Where that is the same as last
// time the pixels are too, and they stay. So a blinking caret costs a tile and not a window, which a computer without a
// GPU sees, and a battery. What is kept beside the window goes the same way: the blurs under glass and the page under a
// menu know the numbers they were made from.
//
// All of it is found out before anything is drawn (plan_frame in renderer.c). Glass reads the frame while it is half done,
// and where that has changed, the frame has to get there once more.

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

static bool boxes_meet(Box a, Box b) { return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1; }
static bool box_empty(Box b) { return !(b.x1 > b.x0) || !(b.y1 > b.y0); }
static Box box_grow(Box b, float by) { return (Box){ b.x0 - by, b.y0 - by, b.x1 + by, b.y1 + by }; }
static Box box_join(Box a, Box b) { return (Box){ fminf(a.x0, b.x0), fminf(a.y0, b.y0), fmaxf(a.x1, b.x1), fmaxf(a.y1, b.y1) }; }
static Box box_meet(Box a, Box b) { return (Box){ fmaxf(a.x0, b.x0), fmaxf(a.y0, b.y0), fminf(a.x1, b.x1), fminf(a.y1, b.y1) }; }
static Box rect_box(const blood_f32x4 *r) { return (Box){ (*r)[0], (*r)[1], (*r)[0] + (*r)[2], (*r)[1] + (*r)[3] }; }
static Box in_window(const UiRenderer *r, Box b) { return box_meet(b, (Box){ 0.0f, 0.0f, r->width, r->height }); }
static Box box_px(const UiRenderer *r, Box b) {
    const float across = (float)r->target.w / r->width, down = (float)r->target.h / r->height;
    return (Box){ b.x0 * across, b.y0 * down, b.x1 * across, b.y1 * down };
}

// The pixels that a box covers, whole or in part.
static Pixels pixels_of(const UiRenderer *r, Box b) {
    b = box_px(r, b);
    float x0 = floorf(fmaxf(b.x0, 0.0f)), y0 = floorf(fmaxf(b.y0, 0.0f));
    float x1 = ceilf(fminf(b.x1, (float)r->target.w)), y1 = ceilf(fminf(b.y1, (float)r->target.h));
    if (!(x1 > x0) || !(y1 > y0)) return (Pixels){ 0 };
    return (Pixels){ (uint32_t)x0, (uint32_t)y0, (uint32_t)(x1 - x0), (uint32_t)(y1 - y0) };
}

static Pixels pixels_meet(Pixels a, Pixels b) {
    const uint32_t x0 = max_u32(a.x, b.x), y0 = max_u32(a.y, b.y);
    const uint32_t x1 = min_u32(a.x + a.w, b.x + b.w), y1 = min_u32(a.y + a.h, b.y + b.h);
    return x1 > x0 && y1 > y0 ? (Pixels){ x0, y0, x1 - x0, y1 - y0 } : (Pixels){ 0 };
}

// --------------------------------------------------------------------------------------------------------------- Tiles

static void close_tiles(Tiles *t) {
    Sums *all[] = { t->now, t->shown, t->below, t->page };
    for (size_t i = 0; i < sizeof(all) / sizeof(all[0]); i++) free(all[i]);
    free(t->redraw);
    free(t->fresh);
    *t = (Tiles){ 0 };
}

static void forget_glass(UiRenderer *r);

// After a frame that didn't reach the GPU, or for a window of another size: nothing that was noted is true.
static void forget_all(UiRenderer *r) {
    Tiles *t = &r->tiles;
    if (t->n) {
        memset(t->shown, 0, t->n * sizeof(Sums));
        memset(t->page, 0, t->n * sizeof(Sums));
    }
    forget_glass(r);
}

static bool open_tiles(UiRenderer *r) {
    Tiles *t = &r->tiles;
    const uint32_t w = r->target.w, h = r->target.h;
    if (t->n && t->w == w && t->h == h && t->scale == r->extent.scale) return true;
    close_tiles(t);
    forget_glass(r);
    const uint32_t across = (w + TILE - 1u) / TILE, down = (h + TILE - 1u) / TILE, n = across * down;
    *t = (Tiles){
        .across = across, .down = down, .n = n, .w = w, .h = h, .scale = r->extent.scale,
        .now = calloc(n, sizeof(Sums)), .shown = calloc(n, sizeof(Sums)), .below = calloc(n, sizeof(Sums)), .page = calloc(n, sizeof(Sums)),
        .redraw = calloc(n, 1u), .fresh = calloc(n, 1u),
    };
    if (t->now && t->shown && t->below && t->page && t->redraw && t->fresh) return true;
    close_tiles(t);
    return false;
}

static TileBox tiles_at(const Tiles *t, Box px) {
    float x0 = fmaxf(px.x0, 0.0f), y0 = fmaxf(px.y0, 0.0f), x1 = fminf(px.x1, (float)t->w), y1 = fminf(px.y1, (float)t->h);
    if (!(x1 > x0) || !(y1 > y0)) return (TileBox){ 0 };
    return (TileBox){ (uint16_t)((uint32_t)x0 / TILE), (uint16_t)((uint32_t)y0 / TILE),
        (uint16_t)(((uint32_t)ceilf(x1) + TILE - 1u) / TILE), (uint16_t)(((uint32_t)ceilf(y1) + TILE - 1u) / TILE) };
}
static TileBox tiles_in(const UiRenderer *r, Box points) { return tiles_at(&r->tiles, box_px(r, points)); }

#define EACH_TILE(t, box, i)                                                \
    for (uint32_t y_ = (box).y0; y_ < (box).y1; y_++)                       \
        for (uint32_t i = y_ * (t)->across + (box).x0, end_ = i - (box).x0 + (box).x1; i < end_; i++)

static uint64_t sum_of_tiles(const Tiles *t, const Sums *sums, TileBox box) {
    uint64_t sum = 1u;
    EACH_TILE(t, box, i) {
        sum = (sum ^ sums[i]) * 0x9E3779B97F4A7C15uLL;
        sum ^= sum >> 32;
    }
    return sum;
}

static void mark_tiles(const Tiles *t, uint8_t *marks, TileBox box) { EACH_TILE(t, box, i) marks[i] = 1u; }

// Adds something that is drawn at `box` to what this frame has drawn there.
static void note(Tiles *t, TileBox box, uint64_t sum) {
    EACH_TILE(t, box, i) {
        uint64_t h = (t->now[i] ^ sum) * 0x9E3779B97F4A7C15uLL;
        h ^= h >> 32;
        t->now[i] = h ? h : 1u;
    }
}

// --------------------------------------------------------------------------------------------------------------- Areas

static uint64_t pixels_n(Pixels p) { return (uint64_t)p.w * p.h; }
static Pixels pixels_join(Pixels a, Pixels b) {
    const uint32_t x = min_u32(a.x, b.x), y = min_u32(a.y, b.y);
    return (Pixels){ x, y, max_u32(a.x + a.w, b.x + b.w) - x, max_u32(a.y + a.h, b.y + b.h) - y };
}
static bool pixels_touch(Pixels a, Pixels b) { return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h; }

static void area_add(Area *area, Pixels p) {
    for (;;) {
        // What is drawn twice would be blended twice, so none of them may lie over another.
        for (uint32_t i = 0; i < area->n;) {
            if (!pixels_touch(area->at[i], p)) { i++; continue; }
            p = pixels_join(area->at[i], p);
            area->at[i] = area->at[--area->n];
            i = 0u;
        }
        if (area->n < AREAS) break;
        uint32_t best = 0u;
        uint64_t least = UINT64_MAX;
        for (uint32_t i = 0; i < area->n; i++) {
            const uint64_t more = pixels_n(pixels_join(area->at[i], p)) - pixels_n(area->at[i]);
            if (more < least) { least = more; best = i; }
        }
        p = pixels_join(area->at[best], p);
        area->at[best] = area->at[--area->n];
    }
    area->at[area->n++] = p;
}

// The places of the tiles with a mark, each `room` pixels larger.
static Area area_of(const Tiles *t, const uint8_t *marks, uint32_t room) {
    Area area = { 0 };
    uint64_t all = 0u;
    for (uint32_t y = 0; y < t->down; y++) {
        for (uint32_t x = 0; x < t->across; x++) {
            if (!marks[y * t->across + x]) continue;
            const uint32_t from = x;
            while (x + 1u < t->across && marks[y * t->across + x + 1u]) x++;
            const uint32_t x0 = from * TILE > room ? from * TILE - room : 0u, y0 = y * TILE > room ? y * TILE - room : 0u;
            const uint32_t x1 = min_u32((x + 1u) * TILE + room, t->w), y1 = min_u32((y + 1u) * TILE + room, t->h);
            area_add(&area, (Pixels){ x0, y0, x1 - x0, y1 - y0 });
        }
    }
    for (uint32_t i = 0; i < area.n; i++) all += pixels_n(area.at[i]);
    // A clear costs less than keeping the rest.
    if (all * 8u > (uint64_t)t->w * t->h * 7u) return (Area){ 1u, { { 0u, 0u, t->w, t->h } } };
    return area;
}

static bool area_is_all(const Tiles *t, const Area *a) { return a->n == 1u && a->at[0].w == t->w && a->at[0].h == t->h; }

// --------------------------------------------------------------------------------------------------- What a frame draws

// What the clip in `ix` cuts, not where it lies: its number changes with what comes before it. Letters have their soft
// edge and their kind of ink above the number.
static uint64_t clip_sum(const Frame *f, uint32_t ix, Box *px) {
    const uint32_t at = ix & 0xFFFFu, marks = ix & ~0xFFFFu;
    if (at >= f->clip_n) return ix + 1u;
    const ClipNote *c = &f->r->clip_notes[at];
    *px = box_meet(*px, c->px);
    return c->sum ^ marks;
}

static bool note_clips(Frame *f, uint32_t n) {
    UiRenderer *r = f->r;
    if (n > r->clip_note_cap) {
        ClipNote *notes = realloc(r->clip_notes, r->clips.capacity * sizeof(ClipNote));
        if (!notes) return false;
        r->clip_notes = notes;
        r->clip_note_cap = r->clips.capacity;
    }
    const ClipRect *clips = r->clips.items;
    f->clip_n = n;
    for (uint32_t i = 0; i < n; i++) {
        const blood_f32x4 *c = &clips[i].rect;
        const bool none = (*c)[0] == 0.0f && (*c)[1] == 0.0f && (*c)[2] == 0.0f && (*c)[3] == 0.0f;
        r->clip_notes[i] = (ClipNote){ 1u, none ? (Box){ -1e9f, -1e9f, 1e9f, 1e9f } : box_grow(box_px(r, rect_box(c)), 1.0f) };
        sum_add(&r->clip_notes[i].sum, &clips[i], sizeof(ClipRect));
    }
    return true;
}

static void note_one(Frame *f, Instances *s, uint32_t i, Box px, uint64_t sum) {
    s->at[i] = tiles_at(&f->r->tiles, px);
    note(&f->r->tiles, s->at[i], sum);
}

static float quad_reach(const QuadInst *q) {
    float alpha = half_at(&q->shadow, 3);
    if (q->kind != 0u || (q->flags & QUAD_FROST) || !(alpha > 0.0f)) return 2.0f;
    return 2.0f + half_at(&q->shadow, 0) * 1.05f * sqrtf(0.5f * logf(fmaxf(alpha * 255.0f, 2.0f))) + fabsf(half_at(&q->shadow, 1));
}

static uint64_t quad_sum(const Frame *f, const QuadInst *given, Box *px) {
    uint64_t sum = 1u, clip = 0u;
    QuadInst q = *given;
    if (q.flags & UI_FLAG_CLIP_INDEX) {
        clip = clip_sum(f, q.flags >> 16u, px);
        q.flags &= 0xFFFFu;
    } else if (q.clip[0] != 0.0f || q.clip[1] != 0.0f || q.clip[2] != 0.0f || q.clip[3] != 0.0f) {
        *px = box_meet(*px, box_grow(box_px(f->r, rect_box(&q.clip)), 1.0f));
    }
    q.flags &= ~UI_FLAG_DRAW_BAND_MASK;
    sum_add(&sum, &q, sizeof(q));
    return sum ^ clip * 3u;
}

static bool is_glass(const QuadInst *q);
static void note_quads(Frame *f, uint32_t start, uint32_t end) {
    Instances *s = &f->r->quads;
    const QuadInst *quads = s->items;
    for (uint32_t i = start; i < end; i++) {
        // plan_glass has those already.
        if (is_glass(&quads[i])) { s->at[i] = (TileBox){ 0 }; continue; }
        Box px = box_px(f->r, box_grow(rect_box(&quads[i].rect), quad_reach(&quads[i])));
        const uint64_t sum = quad_sum(f, &quads[i], &px);
        note_one(f, s, i, px, sum);
    }
}

static void note_images(Frame *f, uint32_t start, uint32_t end) {
    Instances *s = &f->r->images;
    const ImageInst *images = s->items;
    for (uint32_t i = start; i < end; i++) {
        ImageInst image = images[i];
        const ImageSlot *slot = image_of(f->r, image.image);
        Box px = box_grow(box_px(f->r, rect_box(&image.rect)), 1.0f);
        uint64_t sum = slot ? slot->version + 1u : 1u;
        if (image.flags & UI_FLAG_CLIP_INDEX) {
            sum ^= clip_sum(f, image.flags >> 16u, &px) * 3u;
            image.flags &= 0xFFFFu;
        }
        image.flags &= ~UI_FLAG_DRAW_BAND_MASK;
        sum_add(&sum, &image, sizeof(image));
        note_one(f, s, i, px, sum);
    }
}

static void note_tris(Frame *f, uint32_t start, uint32_t end) {
    Instances *s = &f->r->tris;
    const TriInst *tris = s->items;
    for (uint32_t i = start; i < end; i++) {
        TriInst t = tris[i];
        Box box = { fminf(t.a[0], fminf(t.b[0], t.c[0])), fminf(t.a[1], fminf(t.b[1], t.c[1])), fmaxf(t.a[0], fmaxf(t.b[0], t.c[0])), fmaxf(t.a[1], fmaxf(t.b[1], t.c[1])) };
        Box px = box_px(f->r, box_grow(box, 2.0f));
        uint64_t sum = clip_sum(f, t.meta[0], &px);
        t.meta[0] = 0u;
        t.meta[1] &= ~UI_TRI_BAND_MASK;
        sum_add(&sum, &t, sizeof(t));
        note_one(f, s, i, px, sum);
    }
}

static void note_strokes(Frame *f, uint32_t start, uint32_t end) {
    Instances *s = &f->r->strokes;
    const StrokeInst *strokes = s->items;
    for (uint32_t i = start; i < end; i++) {
        StrokeInst t = strokes[i];
        Box box = { fminf(t.ctrl[0], fminf(t.ctrl[2], t.end_w[0])), fminf(t.ctrl[1], fminf(t.ctrl[3], t.end_w[1])), fmaxf(t.ctrl[0], fmaxf(t.ctrl[2], t.end_w[0])), fmaxf(t.ctrl[1], fmaxf(t.ctrl[3], t.end_w[1])) };
        // An arc has its middle, and its radius where others have their end.
        if (t.meta[3] == 2u) box = box_grow((Box){ t.ctrl[0], t.ctrl[1], t.ctrl[0], t.ctrl[1] }, fabsf(t.end_w[0]));
        Box px = box_px(f->r, box_grow(box, t.end_w[2] + 3.0f));
        uint64_t sum = clip_sum(f, t.meta[0], &px);
        t.meta[0] = 0u;
        t.meta[2] &= ~UI_STROKE_BAND_MASK;
        sum_add(&sum, &t, sizeof(t));
        note_one(f, s, i, px, sum);
    }
}

static void note_glyphs(Frame *f, uint32_t start, uint32_t end) {
    Instances *s = &f->r->glyphs;
    const GlyphInst *glyphs = s->items;
    for (uint32_t i = start; i < end; i++) {
        GlyphInst g = glyphs[i];
        // They have their place in pixels already.
        Box px = { g.pos[0] - 1.0f, g.pos[1] - 1.0f, g.pos[0] + half_pair_at(&g.size, 0) + 2.0f, g.pos[1] + half_pair_at(&g.size, 1) + 2.0f };
        uint64_t sum = clip_sum(f, g.clip_ix, &px) ^ f->r->atlas_version << 32;
        g.clip_ix = 0u;
        sum_add(&sum, &g, sizeof(g));
        note_one(f, s, i, px, sum);
    }
}

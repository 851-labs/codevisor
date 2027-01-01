// Symbols that linked packages offer. COFF orders the tables by section suffix. One in a single color shares the atlas of
// the text, and one with colors of its own gets a place in an atlas of its own.
#include "../mac/ui_outlines.h"
#include "../outline_fit.h"
#include "../outline_scale.h"
#include "../ui_host_abi.h"
#include <limits.h>

#pragma section("uiol$a", read)
#pragma section("uiol$z", read)
__declspec(allocate("uiol$a")) const UiOutlineTable outline_begin = {0};
__declspec(allocate("uiol$z")) const UiOutlineTable outline_end = {0};

static bool is_wrap_arrow(const uint8_t *name, size_t len) {
    return len == sizeof "arrow.turn.down.left" - 1 && !memcmp(name, "arrow.turn.down.left", len);
}

// Every outline by the hash of its name, because each icon of each frame asks. `id` is where it is among them.
typedef struct { const UiOutline *outline; uint32_t id; } NamedOutline;
static NamedOutline *names;
static uint32_t names_mask;

static NamedOutline *name_slot(const uint8_t *name, size_t len) {
    uint32_t i = (uint32_t)hash_utf8_bytes(name, (uint32_t)len) & names_mask;
    while (names[i].outline && (strlen(names[i].outline->name) != len || memcmp(names[i].outline->name, name, len)))
        i = (i + 1u) & names_mask;
    return &names[i];
}

static BOOL CALLBACK collect_names(PINIT_ONCE once, void *given, void **made) {
    (void)once; (void)given; (void)made;
    const UiOutlineTable *first = &outline_begin + 1, *end = &outline_end;
    uint32_t count = 0, room = 64;
    for (const UiOutlineTable *t = first; t < end; t++) count += (uint32_t)t->count;
    while (room < count * 2u) room *= 2u;
    names = calloc(room, sizeof *names);
    if (!names) return FALSE;
    names_mask = room - 1u;
    uint32_t id = 0;
    for (const UiOutlineTable *t = first; t < end; t++) {
        for (size_t i = 0; i < t->count; i++, id++) {
            const UiOutline *k = t->outlines + i;
            NamedOutline *slot = name_slot((const uint8_t *)k->name, strlen(k->name));
            if (!slot->outline) *slot = (NamedOutline){ k, id };
        }
    }
    return TRUE;
}

static const UiOutline *outline_named(const uint8_t *name, size_t len, uint32_t *id) {
    static INIT_ONCE once = INIT_ONCE_STATIC_INIT;
    if (!InitOnceExecuteOnce(&once, collect_names, NULL, NULL)) return NULL;
    // The kit still requests the system name for Wrap Lines. Its turn is the
    // horizontal reflection of Go To.
    if (is_wrap_arrow(name, len)) {
        name = (const uint8_t *)"codevisor.go-to";
        len = sizeof "codevisor.go-to" - 1;
    }
    const NamedOutline *slot = name_slot(name, len);
    *id = slot->id;
    return slot->outline;
}

bool ui_text_has_outline(const uint8_t *name, size_t len) {
    uint32_t id;
    return outline_named(name, len, &id) != NULL;
}

// GDI fills integer paths. Average 8 by 8 samples per atlas pixel on a cache miss.
enum { SAMPLES = 8 };
static long least(long a, long b) { return a < b ? a : b; }
static long most(long a, long b) { return a > b ? a : b; }
// `box` holds all of its points, so that a small shape in a large icon is quick.
typedef struct { HDC dc; double height; POINT curve[3]; unsigned count; bool started; RECT box; } Shape;

static void shape_end(Shape *s) {
    if (s->started) CloseFigure(s->dc);
    s->started = false;
    s->count = 0;
}

static void shape_point(Shape *s, double x, double y, bool cubic) {
    POINT p = { lround(x * SAMPLES), lround((s->height - y) * SAMPLES) };
    s->box = (RECT){ least(s->box.left, p.x), least(s->box.top, p.y), most(s->box.right, p.x), most(s->box.bottom, p.y) };
    if (!s->started) {
        MoveToEx(s->dc, p.x, p.y, NULL);
        s->started = true;
    } else if (cubic) s->curve[s->count++] = p;
    else if (s->count == 2) {
        s->curve[2] = p;
        PolyBezierTo(s->dc, s->curve, 3);
        s->count = 0;
    } else LineTo(s->dc, p.x, p.y);
}

#include "../outline_geometry.h"
#include "../outline_colors.h"

// How much of each pixel the shape covers. Only the pixels in `box` can have any.
static void average(const uint32_t *bits, RECT box, uint8_t *covers, uint32_t w, uint32_t h) {
    memset(covers, 0, (size_t)w * h);
    const int stride = (int)w * SAMPLES;
    const long left = most(box.left / SAMPLES, 0), right = least(box.right / SAMPLES, (long)w - 1);
    for (long y = most(box.top / SAMPLES, 0); y <= least(box.bottom / SAMPLES, (long)h - 1); y++) {
        for (long x = left; x <= right; x++) {
            const uint32_t *src = bits + (y * stride + x) * SAMPLES;
            unsigned ink = 0;
            for (int j = 0; j < SAMPLES; j++)
                for (int i = 0; i < SAMPLES; i++) ink += src[j * stride + i] & 255u;
            covers[(size_t)y * w + x] = (uint8_t)((ink + SAMPLES * SAMPLES / 2) / (SAMPLES * SAMPLES));
        }
    }
}

// Draws it on `canvas`, one layer over the other.
static bool draw_outline(const UiOutline *k, double heavy, bool colored, double px, uint32_t w, uint32_t h, uint8_t *canvas) {
    uint8_t *covers = malloc((size_t)w * h);
    BITMAPINFO info = { .bmiHeader = { .biSize = sizeof(BITMAPINFOHEADER), .biWidth = (int)w * SAMPLES,
        .biHeight = -(int)h * SAMPLES, .biPlanes = 1, .biBitCount = 32, .biCompression = BI_RGB } };
    void *bits = NULL;
    HDC dc = covers ? CreateCompatibleDC(NULL) : NULL;
    HBITMAP bitmap = dc ? CreateDIBSection(dc, &info, DIB_RGB_COLORS, &bits, NULL, 0) : NULL;
    bool ok = bitmap != NULL;
    if (ok) {
        HGDIOBJ old = SelectObject(dc, bitmap);
        SelectObject(dc, GetStockObject(WHITE_BRUSH));
        PatBlt(dc, 0, 0, (int)w * SAMPLES, (int)h * SAMPLES, BLACKNESS);
        OutlineMoves across = {0}, down = {0};
        double grown;
        const Place place = outline_place(k, heavy, px, w, h, &across, &down, &grown);
        if (k->layers && (!ui_outline_has_steps(k) || k->along > 0.0f)) heavy = k->along;
        Cursor from = { k->commands, 0 };
        for (uint8_t at = 0; ok && *from.command; at++) {
            Shape shape = { .dc = dc, .height = h, .box = { LONG_MAX, LONG_MAX, LONG_MIN, LONG_MIN } };
            SetPolyFillMode(dc, k->even_odd || (k->layers && (k->layers[at] & UI_OUTLINE_EVEN_ODD)) ? ALTERNATE : WINDING);
            BeginPath(dc);
            read_layer(k, &from, heavy, place, &shape, NULL);
            ok = EndPath(dc) && FillPath(dc) && GdiFlush();
            if (!ok || shape.box.left > shape.box.right) continue;
            average(bits, shape.box, covers, w, h);
            lay_layer(covers, k, at, colored, place, grown, canvas, w, h);
            // The next one starts on black again.
            const RECT box = shape.box;
            PatBlt(dc, box.left - 1, box.top - 1, box.right - box.left + 3, box.bottom - box.top + 3, BLACKNESS);
        }
        free(across.at);
        free(down.at);
        SelectObject(dc, old);
        DeleteObject(bitmap);
    }
    if (dc) DeleteDC(dc);
    free(covers);
    return ok;
}

// A free place in the atlas for icons with colors. NULL when there is none: then the next frame starts with an empty one.
static uint8_t *color_place(UiText *t, uint32_t w, uint32_t h, uint32_t *x, uint32_t *y) {
    ColorAtlas *a = &t->icons;
    if (!a->pixels) {
        a->pixels = calloc((size_t)UI_ICON_ATLAS_DIM * UI_ICON_ATLAS_DIM, 4u);
        a->x = a->y = 1u;
    }
    if (a->x + w + 1u > UI_ICON_ATLAS_DIM) {
        a->x = 1u;
        a->y += a->row + 1u;
        a->row = 0u;
    }
    if (!a->pixels || a->y + h + 1u > UI_ICON_ATLAS_DIM) {
        t->atlas_full = true;
        return NULL;
    }
    *x = a->x;
    *y = a->y;
    a->x += w + 1u;
    if (h > a->row) a->row = h;
    if (!a->dirty_to || *y < a->dirty_from) a->dirty_from = *y;
    if (*y + h > a->dirty_to) a->dirty_to = *y + h;
    return a->pixels + ((size_t)*y * UI_ICON_ATLAS_DIM + *x) * 4u;
}

static bool store_outline(UiText *t, const uint8_t *canvas, uint32_t w, uint32_t h, bool colored, bool reflect, GlyphEntry *e) {
    uint32_t x = 0, y = 0;
    if (colored) {
        uint8_t *to = color_place(t, w, h, &x, &y);
        if (!to) return false;
        for (uint32_t row = 0; row < h; row++)
            memcpy(to + (size_t)row * UI_ICON_ATLAS_DIM * 4u, canvas + (size_t)row * w * 4u, (size_t)w * 4u);
    } else {
        if (!atlas_space(t, w, h)) return false;
        x = t->shelf_x;
        y = t->shelf_y;
        for (uint32_t row = 0; row < h; row++) {
            uint8_t *to = t->atlas + (size_t)(y + row) * UI_ATLAS_DIM + x;
            for (uint32_t i = 0; i < w; i++) to[reflect ? w - 1 - i : i] = canvas[((size_t)row * w + i) * 4u + 3u];
        }
        atlas_commit(t, w, h);
    }
    *e = (GlyphEntry){ .used = true, .x = (uint16_t)x, .y = (uint16_t)y, .w = (uint16_t)w, .h = (uint16_t)h };
    return true;
}

static void emit_outline(UiText *t, EmitCtx *em, const TextRun *tr, const uint8_t *span) {
    if (em->n >= em->cap || tr->byte_len < 2) return;
    float width = roundf(tr->rect[2] * t->scale), height = roundf(tr->rect[3] * t->scale);
    if (!(width >= 1 && height >= 1 && width <= 512 && height <= 512)) return;
    uint32_t w = (uint32_t)width, h = (uint32_t)height, id;
    double points = (tr->size_milli & 0x1fffu) / 64.0;
    size_t len = tr->byte_len - 1;
    const UiOutline *k = NULL;
    char large[128];
    if (points >= 20 && len + sizeof ".large" <= sizeof large) {
        memcpy(large, span + 1, len);
        memcpy(large + len, ".large", sizeof ".large");
        k = outline_named((const uint8_t *)large, len + 6, &id);
    }
    if (!k) k = outline_named(span + 1, len, &id);
    if (!k) return;
    uint8_t weight = (*span & 15u) == UI_ICON_ULTRALIGHT ? 8u : *span & UI_ICON_WEIGHT_MASK;
    bool reflect = is_wrap_arrow(span + 1, len);
    bool colored = (*span & UI_ICON_MULTICOLOR) && weight != 8u && (k->inks || k->fades || k->meshes);
    // The top bit is unused by font glyphs. Scale changes clear the atlas.
    uint64_t key = (1ull << 63) | ((uint64_t)reflect << 62) | ((uint64_t)colored << 61) | ((uint64_t)id << 40) | ((uint64_t)tr->size_milli << 24) |
                   ((uint64_t)weight << 20) | (w << 10) | h;
    GlyphEntry *e = glyph_slot(t, key);
    if (!e) return;
    if (!e->used) {
        OutlineScale by = outline_scale(tr->size_milli & UI_ICON_LARGE, tr->size_milli & UI_ICON_SMALL);
        double px = points > 0 ? points * t->scale : h * 0.82;
        uint8_t *canvas = calloc((size_t)w * h, 4u);
        bool drawn = canvas && draw_outline(k, outline_weight(weight) + by.weight, colored, px * by.size, w, h, canvas)
            && store_outline(t, canvas, w, h, colored, reflect, e);
        free(canvas);
        if (!drawn) return;
        e->key = key;
    }
    const float side = colored ? UI_ICON_ATLAS_DIM : UI_ATLAS_DIM;
    uint32_t i = em->n++;
    GlyphInst *g = &em->out[i];
    g->pos = (blood_f32x2){ roundf(tr->rect[0] * t->scale), roundf(tr->rect[1] * t->scale) };
    g->size = ui_f16x2(width, height);
    g->uv_pos = ui_f16x2((float)e->x / side, (float)e->y / side);
    g->uv_size = ui_f16x2(width / side, height / side);
    // A negative opacity says that the glyph is from the atlas with colors.
    g->color = colored ? ui_f16x4(0, 0, 0, -em->opacity) : em->color;
    g->clip_ix = em->clip_ix;
    if (t->ct_mask && i < t->ct_mask_cap) t->ct_mask[i >> 5] &= ~(1u << (i & 31u));
}

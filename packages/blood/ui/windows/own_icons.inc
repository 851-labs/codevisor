// One-color symbols offered by linked packages. COFF orders the tables by section suffix.
#include "../mac/ui_outlines.h"
#include "../outline_fit.h"
#include "../outline_scale.h"
#include "../ui_host_abi.h"

#pragma section("uiol$a", read)
#pragma section("uiol$z", read)
__declspec(allocate("uiol$a")) const UiOutlineTable outline_begin = {0};
__declspec(allocate("uiol$z")) const UiOutlineTable outline_end = {0};

static bool is_wrap_arrow(const uint8_t *name, size_t len) {
    return len == sizeof "arrow.turn.down.left" - 1 && !memcmp(name, "arrow.turn.down.left", len);
}

static const UiOutline *outline_named(const uint8_t *name, size_t len, uint32_t *id) {
    // The kit still requests the system name for Wrap Lines. Its turn is the
    // horizontal reflection of Go To.
    if (is_wrap_arrow(name, len)) {
        name = (const uint8_t *)"codevisor.go-to";
        len = sizeof "codevisor.go-to" - 1;
    }
    uint32_t index = 0;
    for (uintptr_t p = (uintptr_t)&outline_begin + sizeof(UiOutlineTable); p < (uintptr_t)&outline_end; p += sizeof(UiOutlineTable)) {
        const UiOutlineTable *table = (const UiOutlineTable *)p;
        for (size_t i = 0; i < table->count; i++, index++) {
            const UiOutline *k = table->outlines + i;
            if (!k->layers && strlen(k->name) == len && !memcmp(k->name, name, len)) {
                *id = index;
                return k;
            }
        }
    }
    return NULL;
}

bool ui_text_has_outline(const uint8_t *name, size_t len) {
    uint32_t id;
    return outline_named(name, len, &id) != NULL;
}

// GDI fills integer paths. Average 8 by 8 samples per atlas pixel on a cache miss.
enum { SAMPLES = 8 };
typedef struct { HDC dc; double height; POINT curve[3]; unsigned count; bool started; } Shape;

static void shape_end(Shape *s) {
    if (s->started) CloseFigure(s->dc);
    s->started = false;
    s->count = 0;
}

static void shape_point(Shape *s, double x, double y, bool cubic) {
    POINT p = { lround(x * SAMPLES), lround((s->height - y) * SAMPLES) };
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

static bool fill_outline(UiText *t, const UiOutline *k, double heavy, double px, uint32_t w, uint32_t h, bool reflect) {
    const int stride = (int)w * SAMPLES;
    BITMAPINFO info = { .bmiHeader = { .biSize = sizeof(BITMAPINFOHEADER), .biWidth = stride,
        .biHeight = -(int)h * SAMPLES, .biPlanes = 1, .biBitCount = 32, .biCompression = BI_RGB } };
    HDC dc = CreateCompatibleDC(NULL);
    if (!dc) return false;
    void *bits = NULL;
    HBITMAP bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &bits, NULL, 0);
    if (!bitmap) { DeleteDC(dc); return false; }
    HGDIOBJ old = SelectObject(dc, bitmap);
    SelectObject(dc, GetStockObject(WHITE_BRUSH));
    SetPolyFillMode(dc, k->even_odd ? ALTERNATE : WINDING);
    PatBlt(dc, 0, 0, stride, (int)h * SAMPLES, BLACKNESS);
    OutlineMoves across = {0}, down = {0};
    double grown;
    Place place = outline_place(k, heavy, px, w, h, &across, &down, &grown);
    Cursor from = { k->commands, 0 };
    Shape shape = { .dc = dc, .height = h };
    BeginPath(dc);
    read_layer(k, &from, heavy, place, &shape, NULL);
    free(across.at);
    free(down.at);
    bool ok = EndPath(dc) && FillPath(dc) && GdiFlush();
    if (ok) {
        for (uint32_t y = 0; y < h; y++) {
            uint8_t *out = t->atlas + (t->shelf_y + y) * UI_ATLAS_DIM + t->shelf_x;
            for (uint32_t x = 0; x < w; x++) {
                const uint32_t *src = (uint32_t *)bits + (y * stride + x) * SAMPLES;
                unsigned ink = 0;
                for (int j = 0; j < SAMPLES; j++)
                    for (int i = 0; i < SAMPLES; i++) ink += src[j * stride + i] & 255u;
                out[reflect ? w - 1 - x : x] = (uint8_t)((ink + SAMPLES * SAMPLES / 2) / (SAMPLES * SAMPLES));
            }
        }
    }
    SelectObject(dc, old);
    DeleteObject(bitmap);
    DeleteDC(dc);
    return ok;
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
    // The top bit is unused by font glyphs. Scale changes clear the atlas.
    uint64_t key = (1ull << 63) | ((uint64_t)reflect << 62) | ((uint64_t)id << 40) | ((uint64_t)tr->size_milli << 24) |
                   ((uint64_t)weight << 20) | (w << 10) | h;
    GlyphEntry *e = glyph_slot(t, key);
    if (!e) return;
    if (!e->used) {
        OutlineScale by = outline_scale(tr->size_milli & UI_ICON_LARGE, tr->size_milli & UI_ICON_SMALL);
        double px = points > 0 ? points * t->scale : h * 0.82;
        if (!atlas_space(t, w, h) || !fill_outline(t, k, outline_weight(weight) + by.weight, px * by.size, w, h, reflect)) return;
        *e = (GlyphEntry){ .key = key, .used = true, .x = t->shelf_x, .y = t->shelf_y, .w = w, .h = h };
        atlas_commit(t, w, h);
    }
    uint32_t i = em->n++;
    GlyphInst *g = &em->out[i];
    g->pos = (blood_f32x2){ roundf(tr->rect[0] * t->scale), roundf(tr->rect[1] * t->scale) };
    g->size = ui_f16x2(width, height);
    g->uv_pos = ui_f16x2((float)e->x / UI_ATLAS_DIM, (float)e->y / UI_ATLAS_DIM);
    g->uv_size = ui_f16x2(width / UI_ATLAS_DIM, height / UI_ATLAS_DIM);
    g->color = em->color;
    g->clip_ix = em->clip_ix;
    if (t->ct_mask && i < t->ct_mask_cap) t->ct_mask[i >> 5] &= ~(1u << (i & 31u));
}

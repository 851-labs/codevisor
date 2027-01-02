// Text with FreeType and HarfBuzz: TextRuns become glyphs from two atlases, one of covers and one of colored letters.
// The layout is that of ../mac/metal_mac.m: one line in the middle of its rect, with an ellipsis when it is too wide,
// or lines that wrap at spaces when the rect is taller than 2.2 of them.
//
// The fonts of the interface are in the program itself (faces.c), so it looks the same on every desktop. Fontconfig
// finds everything else: the letters they lack, emoji, and fonts that somebody asks for by name.
#define _GNU_SOURCE
#include "text.h"
#include "directions.h"
#include "faces.h"
#include "fonts.h"
#include "../ui_clips.h"
#include "../ui_ime.h"
#include <math.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_OUTLINE_H
#include FT_MULTIPLE_MASTERS_H
#include FT_TRUETYPE_TABLES_H
#include <hb-ft.h>
#include <hb-ot.h>
#include <hb-raster.h>
#include <hb.h>

#define FONT_CACHE   96u
// The glyph map is open-addressed; GLYPH_BITS sizes it, a power of two.
#define GLYPH_BITS   14u
#define GLYPH_CAP    (1u << GLYPH_BITS)
#define SHAPE_INIT_CAP 4096u
#define SHAPE_CACHE_SETS       512u
#define SHAPE_CACHE_WAYS       4u
#define SHAPE_CACHE_CAP        (SHAPE_CACHE_SETS * SHAPE_CACHE_WAYS)
#define SHAPE_CACHE_MAX_BYTES  512u
#define SHAPE_CACHE_MAX_GLYPHS 256u
_Static_assert((SHAPE_CACHE_SETS & (SHAPE_CACHE_SETS - 1u)) == 0u, "SHAPE_CACHE_SETS must be power of two");
_Static_assert(SHAPE_CACHE_MAX_GLYPHS <= SHAPE_INIT_CAP, "SHAPE_CACHE_MAX_GLYPHS must fit SHAPE_INIT_CAP");
// A larger glyph is never drawn.
#define GLYPH_MAX_PX 2045u
// Above 128 px, keep one raster per glyph instead of four subpixel bins as on the Mac.
#define GLYPH_SINGLE_BIN_PX 128u
// The faces that stand in for letters another face lacks take the slots after the last registrable one.
#define SPARE_SLOT   UI_FACE_SLOTS
#define SPARE_FACES  64u
#define ALL_SLOTS    (UI_FACE_SLOTS + SPARE_FACES)
// Which spare face has a letter, open-addressed by the letter.
#define SPARE_BITS   12u
#define SPARE_CAP    (1u << SPARE_BITS)
#define NO_SPARE     0xFFFFu

// The shapes as they were drawn. Fitting them to the pixels makes words sharper and wrong, and nothing else does it now.
#define LOAD FT_LOAD_NO_HINTING

#include "../interface_fonts.h"

// Where the glyphs of a slot come from.
typedef struct {
    enum { NO_FACE, FILE_FACE, OWN_FACE } from;
    union {
        struct { char path[FONT_PATH]; int index; bool colored; } file; // `colored`: it is here for its emoji.
        struct { UiOwnFace face; int weight; } own;
    };
} FaceSource;

// One face at one pixel size. key is (slot << 16) | (pixel size in quarter pixels).
typedef struct {
    uint32_t   key;
    FT_Face    ft;
    hb_font_t *hb;
    float      ascent_px;
    float      descent_px;
    float      line_px;
    float      cap_px;
    // Added after each letter: Inter runs a little wider than the font that the layout is made for.
    float      tracking;
    // The bullet of Inter, which is drawn smaller, or 0.
    uint32_t   bullet;
    // What the face has for a letter. Of colored bitmaps it has one size, which shrinks to this one by `bitmap_scale`.
    enum { SHAPES, COLORED_BITMAPS, COLORED_SHAPES } has;
    float      bitmap_scale;
    uint64_t   last_use;
    bool       used;
} SizedFont;

typedef struct {
    uint64_t key;
    uint16_t x, y, w, h;
    int16_t  bx, by;
    bool     used;
    // It is in the color atlas.
    bool     colored;
} GlyphEntry;

// One shaped glyph: its id in the face of `slot`, its advance and offsets in pixels. Those of a text are in the order
// somebody reads them in, and visual_order() says where they stand.
typedef struct {
    uint32_t gid;
    uint32_t cluster;
    float    adv, dx, dy;
    uint16_t slot;
    uint8_t  level; // As in directions.h.
    bool     blank;
} Shaped;

// The spare face for one letter.
typedef struct { uint32_t letter; uint16_t slot; bool used; } SpareEntry;

// One cached shaped run: keyed by (font_key, byte_len, bytes[0..byte_len]).
// `buf` holds a single allocation: `glyph_count` `Shaped` records followed by `byte_len` UTF-8 bytes.
typedef struct {
    uint64_t hash;
    uint64_t last_use;
    uint32_t font_key;
    uint32_t byte_len;
    uint32_t glyph_count;
    float    width_px;
    void    *buf;
    bool     used;
} ShapeEntry;

static inline const Shaped *shape_entry_glyphs(const ShapeEntry *e) {
    return (const Shaped *)e->buf;
}

static inline const uint8_t *shape_entry_bytes(const ShapeEntry *e) {
    return (const uint8_t *)e->buf + (size_t)e->glyph_count * sizeof(Shaped);
}

struct UiText {
    // Text is measured on any thread, with the same faces and shapes that draw it.
    pthread_mutex_t mu;
    FT_Library   ft;
    float        scale;
    FaceSource     faces[ALL_SLOTS];
    uint32_t     spares;
    SpareEntry   spare_of[SPARE_CAP];
    SizedFont    fonts[FONT_CACHE];
    uint64_t     clock;
    GlyphEntry   glyphs[GLYPH_CAP];
    UiAtlas      cover, color;
    hb_raster_paint_t *paint;
    hb_buffer_t *buf;
    Shaped      *shaped;
    uint32_t     shaped_cap;
    uint8_t     *levels;
    uint32_t     levels_cap;
    uint32_t    *order;
    uint32_t     order_cap;
    ShapeEntry   shapes[SHAPE_CACHE_CAP];
};

static float srgb_to_lin(uint8_t c) {
    float s = (float)c / 255.0f;
    return s <= 0.04045f ? s / 12.92f : powf((s + 0.055f) / 1.055f, 2.4f);
}

static void own_face(UiOwnFace face, int weight, FaceSource *out) {
    *out = (FaceSource){ .from = OWN_FACE, .own = { face, weight } };
}

uint8_t *ui_atlas_place(UiAtlas *a, uint32_t w, uint32_t h, uint32_t *x, uint32_t *y) {
    if (w == 0u || h == 0u || w > GLYPH_MAX_PX || h > GLYPH_MAX_PX) return NULL;
    uint32_t ax = a->x, ay = a->y, row = a->row;
    if (ax + w + 1u > a->side) {
        ax = 1u;
        ay += row + 1u;
        row = 0u;
    }
    if (w + 2u > a->side || ay + h + 1u > a->side) {
        a->full = true;
        return NULL;
    }
    a->x = ax + w + 1u;
    a->y = ay;
    a->row = h > row ? h : row;
    if (ay < a->dirty_from) a->dirty_from = ay;
    if (ay + h > a->dirty_to) a->dirty_to = ay + h;
    *x = ax;
    *y = ay;
    return a->pixels + ((size_t)ay * a->side + ax) * a->lanes;
}

bool ui_atlas_take_dirty(UiAtlas *a, uint32_t *from, uint32_t *to) {
    if (a->dirty_to <= a->dirty_from) return false;
    *from = a->dirty_from;
    *to = a->dirty_to;
    a->dirty_from = a->side;
    a->dirty_to = 0u;
    return true;
}

// The half floats of a glyph name every pixel of 2048 and no more.
#define ATLAS_LARGEST 2048u
static bool atlas_empty(UiAtlas *a) {
    uint32_t side = a->full && a->side < ATLAS_LARGEST ? a->side * 2u : a->side;
    if (side != a->side) {
        uint8_t *grown = realloc(a->pixels, (size_t)side * side * a->lanes);
        if (grown) { a->pixels = grown; a->side = side; }
    }
    memset(a->pixels, 0, (size_t)a->side * a->side * a->lanes);
    a->x = a->y = 1u;
    a->row = 0u;
    a->dirty_from = 0u;
    a->dirty_to = a->side;
    a->turn++;
    a->full = false;
    return true;
}
static bool atlas_make(UiAtlas *a, uint32_t side, uint32_t lanes) {
    *a = (UiAtlas){ .pixels = calloc((size_t)side * side, lanes), .side = side, .lanes = lanes, .x = 1u, .y = 1u, .dirty_to = side };
    return a->pixels != NULL;
}

static void forget_glyphs(UiText *t) {
    (void)atlas_empty(&t->cover);
    (void)atlas_empty(&t->color);
    memset(t->glyphs, 0, sizeof t->glyphs);
}

static void forget_shapes(UiText *t) {
    for (uint32_t i = 0; i < SHAPE_CACHE_CAP; i++) {
        free(t->shapes[i].buf);
    }
    memset(t->shapes, 0, sizeof(t->shapes));
}

static void drop_font(SizedFont *f) {
    if (f->hb) hb_font_destroy(f->hb);
    if (f->ft) FT_Done_Face(f->ft);
    memset(f, 0, sizeof(*f));
}

UiText *ui_text_create(float scale) {
    UiText *t = calloc(1, sizeof(UiText));
    if (!t) return NULL;
    pthread_mutex_init(&t->mu, NULL);
    bool room = atlas_make(&t->cover, 1024u, 1u) && atlas_make(&t->color, 256u, 4u);
    t->buf = hb_buffer_create();
    t->paint = hb_raster_paint_create_or_fail();
    if (!room || !t->paint || !hb_buffer_allocation_successful(t->buf) || FT_Init_FreeType(&t->ft) != 0 || !FcInit()) {
        ui_text_destroy(t);
        return NULL;
    }
    t->scale = (isfinite(scale) && scale >= 0.25f) ? scale : 1.0f;
    static const int weights[4] = { 400, 500, 600, 700 };
    for (uint32_t w = 0; w < 4; w++) own_face(UI_OWN_SANS, weights[w], &t->faces[w]);
    own_face(UI_OWN_MONO, 400, &t->faces[UI_FACE_MONO]);
    own_face(UI_OWN_SANS, 300, &t->faces[UI_FACE_LIGHT]);
    own_face(UI_OWN_SANS, 400, &t->faces[UI_FACE_TABULAR_MONO]);
    own_face(UI_OWN_ITALIC, 400, &t->faces[UI_FACE_ITALIC]);
    own_face(UI_OWN_ITALIC, 700, &t->faces[UI_FACE_BOLD_ITALIC]);
    own_face(UI_OWN_ITALIC, 500, &t->faces[UI_FACE_MEDIUM_ITALIC]);
    return t;
}

UiAtlas *ui_text_atlas(UiText *t, bool colored) { return colored ? &t->color : &t->cover; }
float ui_text_scale(const UiText *t) { return t->scale; }

void ui_text_destroy(UiText *t) {
    if (!t) return;
    for (uint32_t i = 0; i < FONT_CACHE; i++) {
        if (t->fonts[i].used) drop_font(&t->fonts[i]);
    }
    if (t->buf) hb_buffer_destroy(t->buf);
    if (t->paint) hb_raster_paint_destroy(t->paint);
    if (t->ft) FT_Done_FreeType(t->ft);
    free(t->shaped);
    free(t->levels);
    free(t->order);
    free(t->cover.pixels);
    free(t->color.pixels);
    forget_shapes(t);
    pthread_mutex_destroy(&t->mu);
    free(t);
}

void ui_text_set_scale(UiText *t, float scale) {
    if (!t || !isfinite(scale) || scale < 0.25f || scale == t->scale) return;
    // Faces are sized in pixels, and glyphs rasterized at the old scale would draw at the wrong size.
    pthread_mutex_lock(&t->mu);
    t->scale = scale;
    for (uint32_t i = 0; i < FONT_CACHE; i++) {
        if (t->fonts[i].used) drop_font(&t->fonts[i]);
    }
    forget_glyphs(t);
    forget_shapes(t);
    pthread_mutex_unlock(&t->mu);
}

bool ui_text_begin_frame(UiText *t) {
    if (!t || (!t->cover.full && !t->color.full)) return false;
    pthread_mutex_lock(&t->mu);
    forget_glyphs(t);
    pthread_mutex_unlock(&t->mu);
    return true;
}

// The names under which an app asks for the fonts of the system, with the weight after a dash.
static bool find_system_font(const char *name, int weight, FaceSource *out) {
    static const char prefix[] = ".AppleSystemUIFont";
    if (strncmp(name, prefix, sizeof prefix - 1u) != 0) return false;
    own_face(strncmp(name + sizeof prefix - 1u, "Monospaced", 10u) == 0 ? UI_OWN_MONO : UI_OWN_SANS, weight, out);
    return true;
}
static int css_weight(uint32_t weight) {
    static const int all[4] = { 400, 500, 600, 700 };
    return weight == UI_FACE_LIGHT ? 300 : all[weight > 3u ? 3u : weight];
}

// The font of a spec: a path to one, or the name of a family or a face at `weight`.
static bool find_spec(UiText *t, const uint8_t *spec, uint64_t spec_len, uint32_t weight, FaceSource *out) {
    if (!spec || spec_len == 0 || spec_len >= FONT_PATH || memchr(spec, 0, (size_t)spec_len) != NULL) return false;
    char name[FONT_PATH];
    memcpy(name, spec, (size_t)spec_len);
    name[spec_len] = 0;
    if (find_system_font(name, css_weight(weight), out)) return true;
    FaceSource found = { .from = FILE_FACE };
    if (memchr(name, '/', (size_t)spec_len)) {
        FT_Face probe = NULL;
        if (FT_New_Face(t->ft, name, 0, &probe) != 0) return false;
        FT_Done_Face(probe);
        memcpy(found.file.path, name, (size_t)spec_len + 1u);
    } else if (!ui_fc_resolve_name(name, FcWeightFromOpenType(css_weight(weight)), found.file.path, FONT_PATH, &found.file.index)) return false;
    *out = found;
    return true;
}

bool ui_text_register_face(UiText *t, uint32_t face, const uint8_t *spec, uint64_t spec_len, uint32_t weight) {
    if (!t || face < UI_FACE_USER || face >= UI_FACE_SLOTS) return false;
    if (!spec || spec_len == 0 || spec_len >= FONT_PATH || memchr(spec, 0, (size_t)spec_len) != NULL) return false;
    pthread_mutex_lock(&t->mu);
    FaceSource found = { .from = NO_FACE };
    bool is_there = find_spec(t, spec, spec_len, weight, &found);
    // Whatever the slot held before, no glyph or sized face made from it is used again.
    for (uint32_t i = 0; i < FONT_CACHE; i++) {
        if (t->fonts[i].used && (t->fonts[i].key >> 16) == face) drop_font(&t->fonts[i]);
    }
    forget_glyphs(t);
    forget_shapes(t);
    t->faces[face] = found;
    pthread_mutex_unlock(&t->mu);
    return is_there;
}

static bool same_source(const FaceSource *a, const FaceSource *b) {
    if (a->from != b->from) return false;
    if (a->from == OWN_FACE) return a->own.face == b->own.face && a->own.weight == b->own.weight;
    return a->file.index == b->file.index && strcmp(a->file.path, b->file.path) == 0;
}

// The spare slot that holds `source`, a new one when none does.
static uint16_t spare_slot(UiText *t, const FaceSource *source) {
    for (uint32_t i = 0; i < t->spares; i++) {
        FaceSource *face = &t->faces[SPARE_SLOT + i];
        if (!same_source(face, source)) continue;
        face->file.colored = face->file.colored || source->file.colored;
        return (uint16_t)(SPARE_SLOT + i);
    }
    if (t->spares == SPARE_FACES) return NO_SPARE;
    t->faces[SPARE_SLOT + t->spares] = *source;
    return (uint16_t)(SPARE_SLOT + t->spares++);
}

// The spare slot of a face that has `letter`, in color or bold when that is asked for.
static uint16_t spare_for(UiText *t, uint32_t letter, bool colored, bool bold) {
    uint32_t key = letter | (colored ? 1u << 31 : 0u) | (bold ? 1u << 30 : 0u);
    uint32_t home = (key * 0x9E3779B1u) >> (32u - SPARE_BITS);
    SpareEntry *e = NULL;
    for (uint32_t probe = 0; probe < 16u && !e; probe++) {
        SpareEntry *at = &t->spare_of[(home + probe) & (SPARE_CAP - 1u)];
        if (at->used && at->letter == key) return at->slot;
        if (!at->used) e = at;
    }
    if (!e) e = &t->spare_of[home];
    FaceSource found = { .from = FILE_FACE, .file.colored = colored };
    bool is_there = ui_fc_find_letter(colored ? "Noto Color Emoji" : "sans-serif", letter, colored, bold, found.file.path, FONT_PATH, &found.file.index);
    *e = (SpareEntry){ .letter = key, .slot = is_there ? spare_slot(t, &found) : NO_SPARE, .used = true };
    return e->slot;
}

static FT_Face open_face(UiText *t, const FaceSource *from, float pt) {
    FT_Face face = NULL;
    if (from->from == FILE_FACE) return FT_New_Face(t->ft, from->file.path, from->file.index, &face) == 0 ? face : NULL;
    size_t len = 0u;
    const uint8_t *bytes = ui_own_face(from->own.face, &len);
    if (FT_New_Memory_Face(t->ft, bytes, (FT_Long)len, 0, &face) != 0) return NULL;
    // The axes in the order of the files: Inter has its optical size first, which makes large text finer and tighter.
    FT_Fixed weight = (FT_Fixed)from->own.weight << 16, size = (FT_Fixed)lroundf(fminf(fmaxf(pt, 14.0f), 32.0f) * 65536.0f);
    FT_Fixed at[2] = { from->own.face == UI_OWN_MONO ? weight : size, weight };
    (void)FT_Set_Var_Design_Coordinates(face, from->own.face == UI_OWN_MONO ? 1u : 2u, at);
    return face;
}

// Slot 'slot' at 'size_milli', made on first use and kept in a small LRU; a slot nobody filled
// is the regular sans.
static SizedFont *get_font(UiText *t, uint32_t slot, uint16_t size_milli) {
    // A zero size is the invalid/non-positive sentinel: draw nothing, never clamp up to 6 pt.
    if (!t || size_milli == 0u) return NULL;
    if (slot >= ALL_SLOTS || t->faces[slot].from == NO_FACE) slot = 0;
    float pt = (float)size_milli / 64.0f;
    if (pt < 6.0f) pt = 6.0f;
    float q4 = roundf(pt * t->scale * 4.0f);
    uint32_t px_q4 = q4 < 24.0f ? 24u : (q4 > 65535.0f ? 65535u : (uint32_t)q4);
    uint32_t key = (slot << 16) | px_q4;
    uint32_t free_ix = FONT_CACHE, cold = FONT_CACHE;
    for (uint32_t i = 0; i < FONT_CACHE; i++) {
        SizedFont *f = &t->fonts[i];
        if (f->used && f->key == key) {
            f->last_use = ++t->clock;
            return f;
        }
        if (!f->used) {
            if (free_ix == FONT_CACHE) free_ix = i;
        } else if (cold == FONT_CACHE || f->last_use < t->fonts[cold].last_use) {
            cold = i;
        }
    }
    // Evicting a sized face leaves the atlas alone: a raster stays keyed by slot, size and glyph,
    // and the face made again for that key is the same face.
    SizedFont *f = &t->fonts[free_ix < FONT_CACHE ? free_ix : cold];
    if (f->used) drop_font(f);
    FT_Face face = open_face(t, &t->faces[slot], pt);
    if (!face) return NULL;
    if (FT_HAS_COLOR(face) && !FT_IS_SCALABLE(face)) {
        // Colored bitmaps of one size, which shrink to the size that is asked for.
        if (face->num_fixed_sizes < 1 || FT_Select_Size(face, 0) != 0) {
            FT_Done_Face(face);
            return NULL;
        }
        hb_face_t *shapes = hb_ft_face_create_referenced(face);
        hb_font_t *hb = hb_font_create(shapes);
        hb_face_destroy(shapes);
        hb_ot_font_set_funcs(hb);
        hb_font_set_scale(hb, (int)(px_q4 * 16u), (int)(px_q4 * 16u));
        float px = (float)px_q4 / 4.0f;
        *f = (SizedFont){
            .key = key, .ft = face, .hb = hb, .ascent_px = px, .descent_px = px * 0.25f, .line_px = px * 1.25f, .cap_px = px * 0.7f,
            .has = COLORED_BITMAPS, .bitmap_scale = px / ((float)face->available_sizes[0].y_ppem / 64.0f), .last_use = ++t->clock, .used = true,
        };
        return f;
    }
    if (FT_Set_Char_Size(face, 0, (FT_F26Dot6)(px_q4 * 16u), 72, 72) != 0) {
        FT_Done_Face(face);
        return NULL;
    }
    hb_font_t *hb = hb_ft_font_create_referenced(face);
    if (!hb) {
        FT_Done_Face(face);
        return NULL;
    }
    hb_ft_font_set_load_flags(hb, LOAD);
    f->key = key;
    f->ft = face;
    f->hb = hb;
    hb_face_t *shapes = hb_font_get_face(hb);
    f->has = hb_ot_color_has_paint(shapes) || hb_ot_color_has_layers(shapes) ? COLORED_SHAPES : SHAPES;
    // FreeType tells only the size of the plain letter behind a colored one.
    if (f->has == COLORED_SHAPES) hb_ot_font_set_funcs(hb);
    const FaceSource *source = &t->faces[slot];
    f->bullet = source->from == OWN_FACE && source->own.face != UI_OWN_MONO ? FT_Get_Char_Index(face, 0x2022u) : 0u;
    f->tracking = (t->faces[slot].from == OWN_FACE ? own_tracking(t->faces[slot].own.face, t->faces[slot].own.weight, pt) : 0.0f) * pt * t->scale / 1000.0f;
    // Ascent, descent and what is left of a line are whole points each, as on the Mac.
    float em = pt * t->scale / (float)(face->units_per_EM ? face->units_per_EM : 1000u);
    float up = roundf((float)face->ascender * em / t->scale), down = roundf(-(float)face->descender * em / t->scale);
    // Our own fonts have the lines of San Francisco and its Mono, so that everything lies where it does on the Mac.
    if (t->faces[slot].from == OWN_FACE) {
        own_line(pt, &up, &down);
    }
    float gap = fmaxf(roundf((float)(face->height - face->ascender + face->descender) * em / t->scale), 0.0f);
    f->ascent_px = up * t->scale;
    f->descent_px = down * t->scale;
    f->line_px = (up + down + gap) * t->scale;
    float cap_px = 0.0f;
    const TT_OS2 *os2 = (const TT_OS2 *)FT_Get_Sfnt_Table(face, FT_SFNT_OS2);
    if (os2 && os2->version >= 2u && os2->version != 0xFFFFu && os2->sCapHeight > 0 && face->units_per_EM > 0u) {
        cap_px = (float)FT_MulFix(os2->sCapHeight, face->size->metrics.y_scale) / 64.0f;
    }
    if (!(cap_px > 0.0f)) {
        FT_UInt h_gid = FT_Get_Char_Index(face, 'H');
        if (h_gid != 0u && FT_Load_Glyph(face, h_gid, LOAD) == 0) {
            if (face->glyph->metrics.horiBearingY > 0) {
                cap_px = (float)face->glyph->metrics.horiBearingY / 64.0f;
            } else if (face->glyph->metrics.height > 0) {
                cap_px = (float)face->glyph->metrics.height / 64.0f;
            }
        }
    }
    f->cap_px = cap_px > 0.0f ? cap_px : 0.0f;
    f->last_use = ++t->clock;
    f->used = true;
    return f;
}

// A colored bitmap at the size of `f`: every pixel is the mean of those it covers.
static const GlyphEntry *raster_bitmap(UiText *t, SizedFont *f, uint32_t gid, uint64_t key, GlyphEntry *e) {
    *e = (GlyphEntry){ .key = key, .used = true, .colored = true };
    if (FT_Load_Glyph(f->ft, gid, FT_LOAD_COLOR | FT_LOAD_RENDER) != 0) return e;
    const FT_Bitmap *bm = &f->ft->glyph->bitmap;
    if (bm->pixel_mode != FT_PIXEL_MODE_BGRA || !bm->buffer || bm->pitch <= 0) return e;
    float s = f->bitmap_scale;
    uint32_t w = (uint32_t)ceilf((float)bm->width * s), h = (uint32_t)ceilf((float)bm->rows * s), ax, ay;
    if (w == 0u || h == 0u) return e;
    uint8_t *out = ui_atlas_place(&t->color, w, h, &ax, &ay);
    if (!out) { *e = (GlyphEntry){ .used = false }; return NULL; }
    for (uint32_t y = 0; y < h; y++) {
        for (uint32_t x = 0; x < w; x++) {
            uint32_t x0 = (uint32_t)((float)x / s), x1 = (uint32_t)ceilf((float)(x + 1u) / s);
            uint32_t y0 = (uint32_t)((float)y / s), y1 = (uint32_t)ceilf((float)(y + 1u) / s);
            uint32_t sum[4] = { 0 }, n = (x1 > x0 ? x1 - x0 : 1u) * (y1 > y0 ? y1 - y0 : 1u);
            for (uint32_t v = y0; v < y1 && v < bm->rows; v++) {
                const uint8_t *row = bm->buffer + (size_t)v * (size_t)bm->pitch;
                for (uint32_t u = x0; u < x1 && u < bm->width; u++) {
                    for (uint32_t c = 0; c < 4u; c++) sum[c] += row[u * 4u + c];
                }
            }
            uint8_t *px = out + ((size_t)y * t->color.side + x) * 4u;
            px[0] = (uint8_t)(sum[2] / n); px[1] = (uint8_t)(sum[1] / n); px[2] = (uint8_t)(sum[0] / n); px[3] = (uint8_t)(sum[3] / n);
        }
    }
    e->x = (uint16_t)ax; e->y = (uint16_t)ay; e->w = (uint16_t)w; e->h = (uint16_t)h;
    e->bx = (int16_t)lroundf((float)f->ft->glyph->bitmap_left * s);
    e->by = (int16_t)lroundf((float)f->ft->glyph->bitmap_top * s);
    return e;
}

// A letter of colored shapes, as in the tables COLR and CPAL. NULL without room for it, and nothing in color when `f` has
// this one letter in a single color.
static const GlyphEntry *raster_painted(UiText *t, SizedFont *f, uint32_t gid, uint64_t key, GlyphEntry *e) {
    *e = (GlyphEntry){ .key = key };
    hb_glyph_extents_t box;
    if (!hb_font_get_glyph_extents(f->hb, gid, &box)) return e;
    hb_raster_paint_reset(t->paint);
    hb_raster_paint_set_scale_factor(t->paint, 64.0f, 64.0f);
    if (!hb_raster_paint_set_glyph_extents(t->paint, &box)) return e;
    if (!hb_raster_paint_glyph_or_fail(t->paint, f->hb, gid)) return e;
    hb_raster_image_t *image = hb_raster_paint_render(t->paint);
    if (!image) return e;
    hb_raster_extents_t is;
    hb_raster_image_get_extents(image, &is);
    const uint8_t *from = hb_raster_image_get_buffer(image);
    if (from && is.width > 0u && is.height > 0u && is.width <= GLYPH_MAX_PX && is.height <= GLYPH_MAX_PX) {
        uint32_t ax, ay;
        uint8_t *to = ui_atlas_place(&t->color, is.width, is.height, &ax, &ay);
        for (uint32_t y = 0; to && y < is.height; y++) {
            // The first row of an image is its lowest one.
            const uint8_t *row = from + (size_t)(is.height - 1u - y) * is.stride;
            uint8_t *px = to + (size_t)y * t->color.side * 4u;
            for (uint32_t x = 0; x < is.width; x++, row += 4, px += 4) { px[0] = row[2]; px[1] = row[1]; px[2] = row[0]; px[3] = row[3]; }
        }
        if (to) {
            *e = (GlyphEntry){ .key = key, .x = (uint16_t)ax, .y = (uint16_t)ay, .w = (uint16_t)is.width, .h = (uint16_t)is.height,
                .bx = (int16_t)is.x_origin, .by = (int16_t)(is.y_origin + (int)is.height), .used = true, .colored = true };
        } else e = NULL;
    }
    hb_raster_paint_recycle_image(t->paint, image);
    return e;
}

// The bullet of San Francisco has two thirds of the diameter of Inter's, and a narrower place.
#define BULLET_SIZE 0.663f
#define BULLET_PLACE 0.842f
static void shrink_bullet(FT_Outline *bullet, FT_Pos advance) {
    FT_BBox box;
    FT_Outline_Get_CBox(bullet, &box);
    const FT_Pos x = (box.xMin + box.xMax) / 2, y = (box.yMin + box.yMax) / 2;
    const FT_Fixed size = (FT_Fixed)(BULLET_SIZE * 65536.0f);
    FT_Outline_Translate(bullet, -x, -y);
    FT_Outline_Transform(bullet, &(FT_Matrix){ .xx = size, .yy = size });
    FT_Outline_Translate(bullet, x - (FT_Pos)((float)advance * (1.0f - BULLET_PLACE) / 2.0f), y);
}

static const GlyphEntry *raster(UiText *t, SizedFont *f, uint32_t gid, uint32_t subbin, uint32_t ink) {
    // slot and size 25 bits | ink 2 | glyph 24 | subpixel bin 2.
    uint64_t key = ((uint64_t)f->key << 28) | ((uint64_t)(ink & 3u) << 26) | ((uint64_t)(gid & 0xFFFFFFu) << 2) | (uint64_t)(subbin & 3u);
    uint32_t home = (uint32_t)((key * 0x9E3779B97F4A7C15uLL) >> (64u - GLYPH_BITS));
    uint32_t ix = GLYPH_CAP;
    for (uint32_t probe = 0; probe < 64u; probe++) {
        uint32_t i = (home + probe) & (GLYPH_CAP - 1u);
        if (!t->glyphs[i].used) { ix = i; break; }
        if (t->glyphs[i].key == key) return &t->glyphs[i];
    }
    // 64 occupied probes is a saturated map, not a missing glyph: start over.
    if (ix == GLYPH_CAP) { t->cover.full = true; return NULL; }
    GlyphEntry *e = &t->glyphs[ix];
    if (f->has == COLORED_BITMAPS) return raster_bitmap(t, f, gid, key, e);
    if (f->has == COLORED_SHAPES) {
        const GlyphEntry *painted = raster_painted(t, f, gid, key, e);
        if (!painted || painted->colored) return painted;
    }

    FT_Vector delta = { (FT_Pos)(subbin * 16u), 0 };
    FT_Set_Transform(f->ft, NULL, &delta);
    FT_Error err = FT_Load_Glyph(f->ft, gid, LOAD);
    if (!err && f->ft->glyph->format == FT_GLYPH_FORMAT_OUTLINE) {
        if (gid && gid == f->bullet) shrink_bullet(&f->ft->glyph->outline, f->ft->glyph->advance.x);
        const FT_Pos more = (FT_Pos)lroundf(inks[ink].more_px * 64.0f);
        FT_Outline_Embolden(&f->ft->glyph->outline, more);
        FT_Outline_Translate(&f->ft->glyph->outline, -more / 2, -more / 2);
    }
    if (!err) err = FT_Render_Glyph(f->ft->glyph, FT_RENDER_MODE_NORMAL);
    FT_Set_Transform(f->ft, NULL, NULL);
    const FT_Bitmap *bm = &f->ft->glyph->bitmap;
    uint32_t gw = err ? 0u : bm->width;
    uint32_t gh = err ? 0u : bm->rows;
    size_t stride = bm->pitch >= 0 ? (size_t)bm->pitch : (size_t)(-(ptrdiff_t)bm->pitch);
    FT_Int bl = err ? 0 : f->ft->glyph->bitmap_left;
    FT_Int bt = err ? 0 : f->ft->glyph->bitmap_top;
    if (gw == 0 || gh == 0 || gw > GLYPH_MAX_PX || gh > GLYPH_MAX_PX ||
        bl < INT16_MIN || bl > INT16_MAX || bt < INT16_MIN || bt > INT16_MAX ||
        !bm->buffer || stride < gw || bm->pixel_mode != FT_PIXEL_MODE_GRAY) {
        // Nothing to draw (a space, a colour bitmap, or larger than the atlas): remember that, so it is not loaded again.
        *e = (GlyphEntry){ .key = key, .used = true };
        return e;
    }
    uint32_t ax = 0u, ay = 0u;
    uint8_t *to = ui_atlas_place(&t->cover, gw, gh, &ax, &ay);
    // Glyphs that this frame has already placed name the texels of the others, so nothing is thrown away yet.
    if (!to) return NULL;
    for (uint32_t r = 0; r < gh; r++) {
        // A negative pitch is FreeType's bottom-up flow: the buffer holds the last row first, so
        // top row r sits (gh - 1 - r) rows of |pitch| bytes past the buffer, never before it.
        size_t row = (size_t)(bm->pitch >= 0 ? r : gh - 1u - r) * stride;
        memcpy(to + (size_t)r * t->cover.side, bm->buffer + row, gw);
    }
    *e = (GlyphEntry){
        .key = key,
        .x = (uint16_t)ax, .y = (uint16_t)ay, .w = (uint16_t)gw, .h = (uint16_t)gh,
        .bx = (int16_t)bl, .by = (int16_t)bt,
        .used = true,
    };
    return e;
}

static uint64_t hash_shape_key(uint32_t font_key, const uint8_t *s, uint32_t len) {
    uint64_t h = 0xcbf29ce484222325uLL;
    uint64_t hdr = (uint64_t)font_key;
    for (uint32_t b = 0; b < 8u; b++) {
        h = (h ^ ((hdr >> (b * 8u)) & 0xFFuLL)) * 0x00000100000001b3uLL;
    }
    for (uint32_t b = 0; b < 4u; b++) {
        h = (h ^ (((uint64_t)len >> (b * 8u)) & 0xFFuLL)) * 0x00000100000001b3uLL;
    }
    for (uint32_t i = 0; i < len; i++) {
        h = (h ^ (uint64_t)s[i]) * 0x00000100000001b3uLL;
    }
    h = (h ^ (h >> 30)) * 0xbf58476d1ce4e5b9uLL;
    h = (h ^ (h >> 27)) * 0x94d049bb133111ebuLL;
    return h ^ (h >> 31);
}

// Grows the reusable shaped-glyph scratch buffer to hold at least 'need' glyphs.
// On allocation failure or overflow, keeps the existing buffer and returns its capacity.
static uint32_t ensure_shaped(UiText *t, uint32_t need) {
    if (need <= t->shaped_cap) return need;
    if ((size_t)need > SIZE_MAX / sizeof(Shaped)) return t->shaped_cap;
    uint32_t next = t->shaped_cap ? t->shaped_cap : SHAPE_INIT_CAP;
    while (next < need) {
        if (next > UINT32_MAX / 2u) { next = need; break; }
        next *= 2u;
    }
    if ((size_t)next > SIZE_MAX / sizeof(Shaped)) next = need;
    Shaped *grown = realloc(t->shaped, (size_t)next * sizeof(Shaped));
    if (!grown) return t->shaped_cap;
    t->shaped = grown;
    t->shaped_cap = next;
    return need;
}

// Whether a letter shows as a colored picture by itself.
static bool is_picture(uint32_t c) {
    return (c >= 0x1F300u && c <= 0x1FAFFu) || (c >= 0x1F000u && c <= 0x1F2FFu) ||
           c == 0x231Au || c == 0x231Bu || (c >= 0x23E9u && c <= 0x23ECu) || c == 0x23F0u || c == 0x23F3u ||
           c == 0x25FDu || c == 0x25FEu || c == 0x2614u || c == 0x2615u || (c >= 0x2648u && c <= 0x2653u) ||
           c == 0x267Fu || c == 0x2693u || c == 0x26A1u || c == 0x26AAu || c == 0x26ABu || c == 0x26BDu || c == 0x26BEu ||
           c == 0x26C4u || c == 0x26C5u || c == 0x26CEu || c == 0x26D4u || c == 0x26EAu || c == 0x26F2u || c == 0x26F3u ||
           c == 0x26F5u || c == 0x26FAu || c == 0x26FDu || c == 0x2705u || c == 0x270Au || c == 0x270Bu || c == 0x2728u ||
           c == 0x274Cu || c == 0x274Eu || (c >= 0x2753u && c <= 0x2755u) || c == 0x2757u || (c >= 0x2795u && c <= 0x2797u) ||
           c == 0x27B0u || c == 0x27BFu || c == 0x2B1Bu || c == 0x2B1Cu || c == 0x2B50u || c == 0x2B55u;
}

// What belongs to the letter before it: marks, joiners, variation selectors, skin tones and tags.
static bool is_joined(uint32_t c) {
    if (c < 0x300u) return false;
    if (c == 0x200Cu || c == 0x200Du || (c >= 0x1F3FBu && c <= 0x1F3FFu) || (c >= 0xE0020u && c <= 0xE007Fu)) return true;
    const hb_unicode_general_category_t is = hb_unicode_general_category(hb_unicode_funcs_get_default(), c);
    return is == HB_UNICODE_GENERAL_CATEGORY_NON_SPACING_MARK || is == HB_UNICODE_GENERAL_CATEGORY_ENCLOSING_MARK ||
           is == HB_UNICODE_GENERAL_CATEGORY_SPACING_MARK;
}

static uint32_t letter_len(uint8_t lead) { return lead < 0x80u ? 1u : lead < 0xE0u ? 2u : lead < 0xF0u ? 3u : 4u; }

// The slot of the face that draws the letter at `at`: `slot` when it has it.
static uint16_t slot_for(UiText *t, SizedFont *f, uint16_t slot, const uint8_t *s, uint32_t len, uint32_t at) {
    uint32_t c = ui_utf8_scalar_at(s, len, at);
    uint32_t next = at + letter_len(s[at]);
    uint32_t after = next < len ? ui_utf8_scalar_at(s, len, next) : 0u;
    if ((is_picture(c) && after != 0xFE0Eu) || after == 0xFE0Fu) {
        uint16_t colored = spare_for(t, c, true, false);
        if (colored != NO_SPARE) return colored;
    }
    if (c < 0x20u || FT_Get_Char_Index(f->ft, c) != 0u) return slot;
    const FaceSource *own = &t->faces[slot];
    uint16_t spare = spare_for(t, c, false, own->from == OWN_FACE && own->own.weight >= 600);
    return spare == NO_SPARE ? slot : spare;
}

// Clears 'buf', adds 'len' UTF-8 bytes from 's' with monotone-character clusters, guesses segment
// properties, and shapes with 'hb' and the features in 'own'.
static void shape_bytes(
    hb_font_t *hb, FT_Face ft, hb_buffer_t *buf, const uint8_t *s, uint32_t len, bool backwards, const hb_feature_t *own, uint32_t owns
) {
    // Fixed-width fonts such as Nimbus Mono PS fold "fi" into a single-cell glyph under liga/clig.
    // Disable both for fixed-width faces while keeping rlig, calt, and proportional faces intact.
    static const hb_feature_t k_fixed_width_features[2] = {
        { HB_TAG('l', 'i', 'g', 'a'), 0u, HB_FEATURE_GLOBAL_START, HB_FEATURE_GLOBAL_END },
        { HB_TAG('c', 'l', 'i', 'g'), 0u, HB_FEATURE_GLOBAL_START, HB_FEATURE_GLOBAL_END },
    };
    hb_buffer_clear_contents(buf);
    // Keep control bytes in their own clusters so a following combining mark (including in RTL)
    // is never mistaken for the control byte when suppressing tabs, CR, and LF.
    hb_buffer_set_cluster_level(buf, HB_BUFFER_CLUSTER_LEVEL_MONOTONE_CHARACTERS);
    // HarfBuzz's UTF-8 entry points take int lengths; a run longer than int can hold is cut there.
    int hb_len = len > 0x7FFFFFFFu ? 0x7FFFFFFF : (int)len;
    hb_buffer_add_utf8(buf, (const char *)s, hb_len, 0, hb_len);
    hb_buffer_set_direction(buf, backwards ? HB_DIRECTION_RTL : HB_DIRECTION_LTR);
    hb_buffer_guess_segment_properties(buf);
    bool fixed = ft != NULL && FT_IS_FIXED_WIDTH(ft);
    hb_shape(hb, buf, owns ? own : fixed ? k_fixed_width_features : NULL, owns ? owns : fixed ? 2u : 0u);
}

// Shapes s[from..to), which is at one level, with the face `f` of `slot`, after the `n` glyphs there are.
static uint32_t shape_part(
    UiText *t, SizedFont *f, uint16_t slot, uint8_t level, const uint8_t *s, uint32_t from, uint32_t to, uint32_t n, float *w
) {
    static const hb_feature_t digits[2] = {
        { HB_TAG('t', 'n', 'u', 'm'), 1u, HB_FEATURE_GLOBAL_START, HB_FEATURE_GLOBAL_END },
        { HB_TAG('c', 'a', 's', 'e'), 1u, HB_FEATURE_GLOBAL_START, HB_FEATURE_GLOBAL_END },
    };
    // JetBrains Mono joins === and -> to one sign by default. The Mac's font for code has no such signs.
    static const hb_feature_t single[2] = {
        { HB_TAG('c', 'a', 'l', 't'), 0u, HB_FEATURE_GLOBAL_START, HB_FEATURE_GLOBAL_END },
        { HB_TAG('l', 'i', 'g', 'a'), 0u, HB_FEATURE_GLOBAL_START, HB_FEATURE_GLOBAL_END },
    };
    const bool code = t->faces[slot].from == OWN_FACE && t->faces[slot].own.face == UI_OWN_MONO;
    const hb_feature_t *own = slot == UI_FACE_TABULAR_MONO ? digits : code ? single : NULL;
    const bool backwards = level % 2u;
    shape_bytes(f->hb, f->ft, t->buf, s + from, to - from, backwards, own, own ? 2u : 0u);
    unsigned int count = 0;
    const hb_glyph_info_t *info = hb_buffer_get_glyph_infos(t->buf, &count);
    const hb_glyph_position_t *pos = hb_buffer_get_glyph_positions(t->buf, &count);
    uint32_t room = ensure_shaped(t, n + (uint32_t)count);
    for (uint32_t k = 0; k < count && n < room; k++, n++) {
        // HarfBuzz answers from the left to the right.
        const uint32_t i = backwards ? count - 1u - k : k;
        Shaped g = {
            .gid = info[i].codepoint, .cluster = from + info[i].cluster, .slot = slot, .level = level,
            .adv = (float)pos[i].x_advance / 64.0f + (pos[i].x_advance > 0 ? f->tracking : 0.0f),
            .dx = (float)pos[i].x_offset / 64.0f, .dy = (float)pos[i].y_offset / 64.0f,
        };
        if (g.gid && g.gid == f->bullet) g.adv *= BULLET_PLACE;
        uint8_t ch = g.cluster < to ? s[g.cluster] : 0u;
        if (ch == '\t' || ch == '\r' || ch == '\n') {
            // Render tabs as a single blank space and suppress CR/LF so they never draw .notdef.
            hb_codepoint_t space = 0;
            float adv = 0.0f;
            if (ch == '\t' && hb_font_get_nominal_glyph(f->hb, ' ', &space)) adv = (float)hb_font_get_glyph_h_advance(f->hb, space) / 64.0f;
            g = (Shaped){ .cluster = g.cluster, .adv = adv, .slot = slot, .level = level, .blank = true };
        }
        t->shaped[n] = g;
        *w += g.adv;
    }
    return n;
}

// The font that draws a part of a text in `f`. The Mac draws small emoji a fifth larger than the letters beside them, and
// large ones less so. Between letters of one width they stay as they are, or they wouldn't fit their columns.
static SizedFont *part_font(UiText *t, SizedFont *f, uint16_t slot, uint16_t size_milli) {
    if (slot == f->key >> 16) return f;
    const FaceSource *source = &t->faces[slot];
    if (source->from != FILE_FACE || !source->file.colored || FT_IS_FIXED_WIDTH(f->ft)) return get_font(t, slot, size_milli);
    const float pt = (float)size_milli / 64.0f, large = fminf(fmaxf((pt - 13.0f) / 11.0f, 0.0f), 1.0f);
    return get_font(t, slot, (uint16_t)fminf((float)size_milli * (1.2f - 0.2f * large), 65535.0f));
}

// Room for `need` of them in `*buffer`, which keeps nothing of what it held.
static bool make_room(void **buffer, uint32_t *cap, uint32_t need, size_t one) {
    if (need <= *cap) return true;
    void *grown = malloc((size_t)need * one);
    if (!grown) return false;
    free(*buffer);
    *buffer = grown;
    *cap = need;
    return true;
}

// Shapes 'len' bytes; letters that 'f' lacks come from the spare faces. Answers the glyph count
// and, through width_px, their whole advance, and returns the glyphs in *out_glyphs.
static uint32_t shape(UiText *t, SizedFont *f, uint16_t size_milli, const uint8_t *s, uint32_t len, float *width_px, const Shaped **out_glyphs) {
    if (!s || len == 0u) {
        *width_px = 0.0f;
        *out_glyphs = t->shaped;
        return 0u;
    }
    const uint32_t font_key = f->key;
    const uint16_t slot = (uint16_t)(font_key >> 16);
    bool cacheable = len <= SHAPE_CACHE_MAX_BYTES;
    uint64_t key_hash = 0uLL;
    ShapeEntry *victim = NULL;
    if (cacheable) {
        key_hash = hash_shape_key(font_key, s, len);
        ShapeEntry *set = &t->shapes[(key_hash & (SHAPE_CACHE_SETS - 1u)) * SHAPE_CACHE_WAYS];
        for (uint32_t way = 0; way < SHAPE_CACHE_WAYS; way++) {
            if (set[way].used && set[way].hash == key_hash && set[way].font_key == font_key && set[way].byte_len == len &&
                memcmp(shape_entry_bytes(&set[way]), s, (size_t)len) == 0) {
                set[way].last_use = ++t->clock;
                *width_px = set[way].width_px;
                *out_glyphs = set[way].glyph_count > 0u ? shape_entry_glyphs(&set[way]) : t->shaped;
                return set[way].glyph_count;
            }
            if (!set[way].used) {
                if (!victim || victim->used) victim = &set[way];
            } else if (!victim || (victim->used && set[way].last_use < victim->last_use)) {
                victim = &set[way];
            }
        }
    }
    const bool both_ways = ui_runs_backwards(s, len) && make_room((void **)&t->levels, &t->levels_cap, len, sizeof *t->levels);
    if (both_ways) ui_levels(s, len, t->levels);
    float w = 0.0f;
    uint32_t n = 0u, from = 0u;
    uint16_t now = slot;
    uint8_t level = both_ways ? t->levels[0] : 0u;
    for (uint32_t at = 0u; at < len; at += letter_len(s[at])) {
        // Letters of ASCII are in every face that text is set in, unless a sign after one makes it a picture.
        uint8_t ahead = at + 1u < len ? s[at + 1u] : 0u;
        uint16_t want = now;
        if (s[at] < 0x80u && ahead < 0x80u) want = slot;
        else if (at == from || !is_joined(ui_utf8_scalar_at(s, len, at))) {
            // A picture made of several stays in one part.
            bool goes_on = at >= 3u && at > from && s[at - 3u] == 0xE2u && s[at - 2u] == 0x80u && s[at - 1u] == 0x8Du;
            if (!goes_on) want = slot_for(t, f, slot, s, len, at);
        }
        const uint8_t next_level = both_ways ? t->levels[at] : 0u;
        if (want == now && next_level == level) continue;
        if (at > from) {
            SizedFont *part = part_font(t, f, now, size_milli);
            if (part) n = shape_part(t, part, now, level, s, from, at, n, &w);
        }
        from = at;
        now = want;
        level = next_level;
    }
    SizedFont *last = part_font(t, f, now, size_milli);
    if (last) n = shape_part(t, last, now, level, s, from, len, n, &w);
    *width_px = w;
    *out_glyphs = t->shaped;
    if (cacheable && victim && n <= SHAPE_CACHE_MAX_GLYPHS) {
        size_t glyph_bytes = (size_t)n * sizeof(Shaped);
        void *raw = malloc(glyph_bytes + (size_t)len);
        if (raw) {
            if (n > 0u) memcpy(raw, t->shaped, glyph_bytes);
            memcpy((uint8_t *)raw + glyph_bytes, s, (size_t)len);
            free(victim->buf);
            *victim = (ShapeEntry){
                .hash = key_hash, .last_use = ++t->clock, .font_key = font_key,
                .byte_len = len, .glyph_count = n, .width_px = w, .buf = raw, .used = true,
            };
            if (n > 0u) *out_glyphs = shape_entry_glyphs(victim);
        }
    }
    return n;
}

// The glyphs [i0, i1) of one line in the order they stand in, or NULL when somebody reads them in that order too.
// This is rule L2 of Unicode's annex 9: what runs backwards is turned around, the inner parts first.
static const uint32_t *visual_order(UiText *t, const Shaped *shaped, uint32_t i0, uint32_t i1) {
    uint8_t top = 0u;
    for (uint32_t i = i0; i < i1; i++) if (shaped[i].level > top) top = shaped[i].level;
    const uint32_t n = i1 - i0;
    if (top == 0u || !make_room((void **)&t->order, &t->order_cap, n, sizeof *t->order)) return NULL;
    for (uint32_t i = 0u; i < n; i++) t->order[i] = i0 + i;
    for (uint8_t level = top; level > 0u; level--) {
        for (uint32_t i = 0u, end; i < n; i = end + 1u) {
            for (end = i; end < n && shaped[t->order[end]].level >= level;) end++;
            for (uint32_t a = i, b = end; a + 1u < b; a++) {
                const uint32_t first = t->order[a];
                t->order[a] = t->order[--b];
                t->order[b] = first;
            }
        }
    }
    return t->order;
}

typedef struct {
    blood_f16x4 color;
    uint32_t    clip_ix;
    GlyphInst  *out;
    uint32_t    n;
    uint32_t    cap;
    // The run's TextRun.shift in pixels and its TextRun.loose: zero for a run at rest.
    float       shift_x, shift_y, loose, zoom, zoom_y;
    uint16_t    size_milli;
} Emit;

static void emit_glyph(UiText *t, Emit *em, SizedFont *f, uint32_t gid, float gx, float base_px, float dy) {
    if (em->n >= em->cap || !isfinite(gx) || !isfinite(base_px) || !isfinite(dy)) return;
    bool single_bin = (f->key & 0xFFFFu) > GLYPH_SINGLE_BIN_PX * 4u;
    float fl = single_bin ? roundf(gx) : floorf(gx);
    uint32_t subbin = single_bin ? 0u : ((uint32_t)floorf((gx - fl) * 4.0f) & 3u);
    const float alpha = (float)em->color[3];
    const uint32_t ink = alpha > 0 ? ink_step((float)em->color[0] / alpha, (float)em->color[1] / alpha, (float)em->color[2] / alpha) : 0;
    const GlyphEntry *e = raster(t, f, gid, subbin, ink);
    if (!e || e->w == 0 || e->h == 0) return;
    float inv = 1.0f / (float)(e->colored ? t->color.side : t->cover.side);
    GlyphInst *g = &em->out[em->n++];
    // At rest a glyph is the raster of its quarter-pixel bin on a whole pixel, and its baseline is
    // on a whole pixel. A run in motion is that same raster moved by its shift, between pixels
    // (glyph_fs), plus the share of the rest's rounding it has let go of.
    float snap_y = roundf(base_px - dy);
    g->pos = (blood_f32x2){ fl + (float)e->bx, snap_y - (float)e->by };
    if (em->shift_x != 0.0f || em->shift_y != 0.0f || em->loose != 0.0f) {
        g->pos = (blood_f32x2){
            g->pos[0] + em->shift_x + em->loose * (gx - fl - 0.25f * (float)subbin),
            g->pos[1] + em->shift_y + em->loose * (base_px - dy - snap_y),
        };
    }
    if (em->zoom != 1.0f || em->zoom_y != 1.0f) {
        g->pos = (blood_f32x2){ g->pos[0] * em->zoom, g->pos[1] * em->zoom_y };
    }
    // A colored letter has only its opacity, as a negative alpha.
    g->color = e->colored ? (blood_f16x4){ 0, 0, 0, -em->color[3] } : em->color;
    g->size = (blood_f16x2){ (_Float16)(e->w * em->zoom), (_Float16)(e->h * em->zoom_y) };
    g->uv_pos = (blood_f16x2){ (_Float16)((float)e->x * inv), (_Float16)((float)e->y * inv) };
    g->uv_size = (blood_f16x2){ (_Float16)((float)e->w * inv), (_Float16)((float)e->h * inv) };
    g->clip_ix = e->colored ? em->clip_ix & 0x3FFFFFFFu : em->clip_ix;
}

// Shaped glyphs [i0, i1) from pen x_px on the baseline base_px.
static void emit_range(UiText *t, Emit *em, SizedFont *f, const Shaped *shaped, uint32_t i0, uint32_t i1, float x_px, float base_px) {
    float pen = x_px;
    const uint32_t *order = visual_order(t, shaped, i0, i1);
    for (uint32_t i = i0; i < i1; i++) {
        const Shaped *g = &shaped[order ? order[i - i0] : i];
        SizedFont *from = part_font(t, f, g->slot, em->size_milli);
        if (!g->blank && from) emit_glyph(t, em, from, g->gid, pen + g->dx, base_px, g->dy);
        pen += g->adv;
    }
}

// Matches ui_text_metrics and FontMetrics.{line_h,base} (../text/metrics.blood).
static void norm_line_metrics(const SizedFont *f, float *nat_px, float *nat_base) {
    float desc = f->descent_px > 0.0f ? f->descent_px : 0.0f;
    float sum = f->ascent_px + desc;
    float line = f->line_px > sum ? f->line_px : sum;
    *nat_px = line;
    *nat_base = (line + f->ascent_px - desc) * 0.5f;
}

static void emit_line(UiText *t, Emit *em, SizedFont *f, const uint8_t *s, uint32_t len, const TextRun *tr) {
    float sc = t->scale;
    float box_x = tr->rect[0] * sc, box_w = tr->rect[2] * sc;
    float tw = 0.0f;
    const Shaped *shaped = NULL;
    uint32_t n = shape(t, f, tr->size_milli, s, len, &tw, &shaped);
    uint32_t keep = n;
    uint32_t ell = 0;
    float ell_adv = 0.0f;
    if (tw > (tr->rect[2] + 1.0f) * sc && tr->rect[2] > 20.0f) {
        // Too wide: as many glyphs as fit beside an ellipsis, then the ellipsis.
        ell = FT_Get_Char_Index(f->ft, 0x2026u);
        if (ell && FT_Load_Glyph(f->ft, ell, LOAD) == 0) ell_adv = (float)f->ft->glyph->advance.x / 64.0f;
        float w = 0.0f;
        keep = 0;
        while (keep < n && w + shaped[keep].adv <= box_w - ell_adv) w += shaped[keep++].adv;
        tw = w + ell_adv;
    }
    float ox = box_x;
    uint8_t al = tr->align & 0x03u;
    if (al == 1 && tw < box_w) ox += (box_w - tw) * 0.5f;
    else if (al == 2 && tw < box_w) ox += box_w - tw;
    bool untrimmed = false;
    float pitch_pt = ui_run_line_pitch(tr, &untrimmed);
    float nat_px = 0.0f, nat_base = 0.0f;
    if (untrimmed) norm_line_metrics(f, &nat_px, &nat_base);
    float base;
    if ((tr->align & UI_RUN_TRIM_CAP) != 0u && f->cap_px > 0.0f) {
        base = tr->rect[1] * sc + (tr->rect[3] * sc + f->cap_px) * 0.5f;
    } else if (untrimmed && nat_px > 0.0f && isfinite(nat_px)) {
        float pitch_px = pitch_pt * sc;
        float line_y = tr->rect[1] * sc + (tr->rect[3] * sc - pitch_px) * 0.5f
            + ui_line_inset(pitch_px, nat_px, nat_base);
        base = line_y + nat_base;
    } else {
        base = tr->rect[1] * sc + (tr->rect[3] * sc + f->ascent_px - f->descent_px) * 0.5f;
    }
    const bool cut = keep < n && ell;
    // A line that runs from the right to the left ends on the left.
    if (cut && ui_starts_backwards(s, len)) {
        emit_glyph(t, em, f, ell, ox, base, 0.0f);
        emit_range(t, em, f, shaped, 0, keep, ox + ell_adv, base);
        return;
    }
    emit_range(t, em, f, shaped, 0, keep, ox, base);
    if (cut) {
        float pen = ox;
        for (uint32_t i = 0; i < keep; i++) pen += shaped[i].adv;
        emit_glyph(t, em, f, ell, pen, base, 0.0f);
    }
}

// Where a line of a paragraph starts in its box: a text without an alignment of its own starts where somebody starts to
// read it. Spaces at its end have no place.
static float line_start(const TextRun *tr, bool backwards, const uint8_t *s, const Shaped *shaped, uint32_t i0, uint32_t i1, float box_w) {
    const uint8_t align = tr->align & 0x03u;
    if (align == 0u && !backwards) return 0.0f;
    while (i1 > i0 && s[shaped[i1 - 1u].cluster] == ' ') i1--;
    float rest = box_w;
    for (uint32_t i = i0; i < i1; i++) rest -= shaped[i].adv;
    return rest <= 0.0f ? 0.0f : align == 1u ? rest * 0.5f : rest;
}

// A run taller than 2.2 lines: each paragraph wrapped greedily at its spaces.
// Returns the number of lines visited; when em is NULL, counts lines without rasterizing.
static uint32_t emit_wrapped(UiText *t, Emit *em, SizedFont *f, const uint8_t *s, uint32_t len, const TextRun *tr) {
    float sc = t->scale;
    float box_x = tr->rect[0] * sc, box_w = tr->rect[2] * sc;
    float top = tr->rect[1] * sc;
    float bottom = (tr->rect[1] + tr->rect[3]) * sc;
    double rel_bottom = (double)tr->rect[3] * (double)sc + 0.5;
    bool untrimmed = false;
    float pitch_pt = ui_run_line_pitch(tr, &untrimmed);
    bool explicit_pitch = pitch_pt > 0.0f;
    float pitch = explicit_pitch ? pitch_pt * sc : f->line_px;
    float nat_px = 0.0f, nat_base = 0.0f;
    norm_line_metrics(f, &nat_px, &nat_base);
    float inset = untrimmed ? ui_line_inset(pitch, nat_px, nat_base) : 0.0f;
    float base0 = explicit_pitch
        ? (top + inset + nat_base)
        : (tr->rect[1] * sc + pitch - f->descent_px);
    float base = base0;
    uint32_t line_idx = 0u;
    uint32_t p0 = 0;
    while (p0 <= len) {
        if (line_idx == UINT32_MAX || (em && em->n >= em->cap)) return line_idx;
        uint32_t p1 = p0;
        while (p1 < len && s[p1] != '\n' && s[p1] != '\r') p1++;
        float pw = 0.0f;
        const Shaped *shaped = NULL;
        uint32_t n = p1 > p0 ? shape(t, f, tr->size_milli, s + p0, p1 - p0, &pw, &shaped) : 0u;
        const bool backwards = em && ui_starts_backwards(s + p0, p1 - p0);
        uint32_t start = 0;
        do {
            if (line_idx == UINT32_MAX || (em && em->n >= em->cap)) return line_idx;
            if (explicit_pitch) {
                double rel_end = untrimmed
                    ? ((double)line_idx + 1.0) * (double)pitch
                    : (double)line_idx * (double)pitch + (double)nat_px;
                if (!(rel_end <= rel_bottom)) return line_idx;
                base = base0 + (float)line_idx * pitch;
            } else if (base + f->descent_px > bottom + 0.5f) {
                return line_idx;
            }
            float w = 0.0f;
            uint32_t i = start, brk = UINT32_MAX;
            while (i < n) {
                float a = shaped[i].adv;
                bool space = s[p0 + shaped[i].cluster] == ' ';
                if (w + a > box_w && i > start) {
                    // HostText.wrap consumes the first space if none in this run fit.
                    if (space && brk != i - 1u) brk = i;
                    break;
                }
                if (space) brk = i;
                w += a;
                i++;
            }
            uint32_t end = i, next = i;
            if (i < n && brk != UINT32_MAX && brk > start) { end = brk; next = brk + 1; }
            if (em) emit_range(t, em, f, shaped, start, end, box_x + line_start(tr, backwards, s + p0, shaped, start, end, box_w), base);
            if (!explicit_pitch) base += pitch;
            line_idx++;
            start = next;
        } while (start < n);
        if (p1 >= len) break;
        p0 = p1 + ((s[p1] == '\r' && p1 + 1u < len && s[p1 + 1u] == '\n') ? 2u : 1u);
    }
    return line_idx;
}

static inline bool clip_rect_valid(ClipRect c) {
    return c.rect[2] > 0.0f && c.rect[3] > 0.0f && c.rect[2] < 1e9f && c.rect[3] < 1e9f;
}

uint32_t ui_text_shape(
    UiText *t, const TextRun *runs, uint32_t run_count, const uint8_t *text_bytes, uint64_t text_len, bool overlay, uint32_t band,
    GlyphInst *out, uint32_t start, uint32_t cap, ClipRect *clips, uint32_t *clip_count, uint32_t clip_cap, uint32_t frame_clips
) {
    if (!t || !runs || !text_bytes || !out) return 0;
    pthread_mutex_lock(&t->mu);
    Emit em = { .out = out, .n = start, .cap = cap };
    for (uint32_t i = 0; i < run_count; i++) {
        const TextRun *tr = &runs[i];
        if (((tr->align & UI_RUN_OVERLAY) != 0) != overlay) continue;
        if (band != UINT32_MAX && ui_run_band(tr) != band) continue;
        // size_milli == 0 encodes a non-positive/NaN/Inf point size: draw zero pixels.
        if (tr->size_milli == 0u) continue;
        if (tr->byte_len == 0 || (uint64_t)tr->byte_off + (uint64_t)tr->byte_len > text_len) continue;
        if (!isfinite(tr->rect[0]) || !isfinite(tr->rect[1]) || !isfinite(tr->rect[2]) || !isfinite(tr->rect[3])) continue;
        if (!(tr->rect[2] > 1.0f) || !(tr->rect[3] > 1.0f) || tr->rgba[3] == 0) continue;

        // A run in motion is drawn TextRun.shift points from its rect.
        float shift_x = isfinite(tr->shift[0]) ? tr->shift[0] : 0.0f;
        float shift_y = isfinite(tr->shift[1]) ? tr->shift[1] : 0.0f;
        em.shift_x = shift_x * t->scale;
        em.shift_y = shift_y * t->scale;
        em.loose = isfinite(tr->loose) ? fminf(fmaxf(tr->loose, 0.0f), 1.0f) : 0.0f;

        bool clip_indexed = (tr->align & UI_RUN_CLIP_INDEX) != 0u;
        bool banded = (tr->align & (UI_RUN_BANDED | UI_RUN_CLIP_INDEX)) == (UI_RUN_BANDED | UI_RUN_CLIP_INDEX);
        ClipRect ref_clip = { .rect = { 0.0f, 0.0f, 0.0f, 0.0f } };
        bool has_ref = false;
        bool has_clip = false;
        float parent_y = 0.0f, parent_h = 0.0f;
        bool trim_cap = (tr->align & UI_RUN_TRIM_CAP) != 0u;
        bool untrimmed = false;
        float pitch_pt = ui_run_line_pitch(tr, &untrimmed);
        // Untrimmed pitched runs can shift outside tr->rect (including zero-cap_px fonts with
        // UI_RUN_TRIM_CAP), so defer vertical culling until font metrics are loaded.
        bool defer_vclip = untrimmed && pitch_pt > 0.0f;
        // Glyphs are clipped to the run's rect, where it is drawn, cut by its clip when it has one.
        float box_y = tr->rect[1] + shift_y, box_h = tr->rect[3];
        float cx = tr->rect[0] + shift_x, cy = box_y, cw = tr->rect[2], ch = box_h;
        if (clip_indexed) {
            uint32_t ref_ix = 0u;
            memcpy(&ref_ix, &tr->clip, sizeof(ref_ix));
            if (!(banded && ref_ix == UI_NO_CLIP)) {
                if (!clips || ref_ix >= frame_clips || ref_ix >= clip_cap) continue;
                ref_clip = clips[ref_ix];
                if (!isfinite(ref_clip.rect[0]) || !isfinite(ref_clip.rect[1]) ||
                    !isfinite(ref_clip.rect[2]) || !isfinite(ref_clip.rect[3])) continue;
                if (ref_clip.rect[0] != 0.0f || ref_clip.rect[1] != 0.0f || ref_clip.rect[2] != 0.0f || ref_clip.rect[3] != 0.0f) {
                    float x0 = fmaxf(cx, ref_clip.rect[0]), y0 = fmaxf(cy, ref_clip.rect[1]);
                    float x1 = fminf(cx + cw, ref_clip.rect[0] + ref_clip.rect[2]), y1 = fminf(cy + ch, ref_clip.rect[1] + ref_clip.rect[3]);
                    cx = x0; cy = y0; cw = fmaxf(0.0f, x1 - x0); ch = fmaxf(0.0f, y1 - y0);
                    has_ref = true;
                    has_clip = true;
                    parent_y = ref_clip.rect[1];
                    parent_h = ref_clip.rect[3];
                }
            }
        } else if (tr->clip[0] != 0.0f || tr->clip[1] != 0.0f || tr->clip[2] != 0.0f || tr->clip[3] != 0.0f) {
            if (!isfinite(tr->clip[0]) || !isfinite(tr->clip[1]) ||
                !isfinite(tr->clip[2]) || !isfinite(tr->clip[3])) continue;
            float x0 = fmaxf(cx, tr->clip[0]), y0 = fmaxf(cy, tr->clip[1]);
            float x1 = fminf(cx + cw, tr->clip[0] + tr->clip[2]), y1 = fminf(cy + ch, tr->clip[1] + tr->clip[3]);
            cx = x0; cy = y0; cw = fmaxf(0.0f, x1 - x0); ch = fmaxf(0.0f, y1 - y0);
            has_clip = true;
            parent_y = tr->clip[1];
            parent_h = tr->clip[3];
        }
        if (!isfinite(cx) || !isfinite(cy) || !isfinite(box_y) || !(cw > 0.5f) ||
            (!defer_vclip && !(ch > 0.5f)) || (has_clip && !(parent_h > 0.5f))) continue;
        // Every text run requires a clip slot; fail closed (drop) when the clip table is full.
        if (!clips || !clip_count || *clip_count >= clip_cap) continue;
        if (defer_vclip && em.n >= em.cap) continue;
        SizedFont *f = get_font(t, tr->face, tr->size_milli);
        if (!f) continue;
        const uint8_t *s = text_bytes + tr->byte_off;
        em.zoom = ui_run_scale(tr);
        em.zoom_y = ui_run_scale_y(tr, em.zoom);
        TextRun natural;
        if (em.zoom != 1.0f || em.zoom_y != 1.0f) {
            natural = ui_natural_run_xy(tr, em.zoom, em.zoom_y);
            tr = &natural;
            em.loose = 1.0f;
            em.shift_x /= em.zoom;
            em.shift_y /= em.zoom_y;
        }
        em.size_milli = tr->size_milli;
        float size_pt = (float)tr->size_milli / 64.0f;
        bool wrapped = !trim_cap && tr->rect[3] > size_pt * 2.2f;
        bool has_fade_rect = clip_indexed
            ? (has_ref && ref_clip.rect[2] > 0.0f && ref_clip.rect[3] > 0.0f)
            : (tr->clip[2] > 0.0f && tr->clip[3] > 0.0f);
        bool has_fade_y = isfinite(tr->fade_y) && tr->fade_y > 0.0f && has_fade_rect;
        bool single_pass_wrap = false, have_span = false;
        float nat_px = 0.0f, pitch_px = 0.0f;
        double top_inset = 0.0, ly0 = 0.0;
        if (defer_vclip) {
            float sc = t->scale;
            if (!isfinite(sc) || !(sc > 0.0f)) continue;
            float nat_base = 0.0f;
            norm_line_metrics(f, &nat_px, &nat_base);
            pitch_px = pitch_pt * sc;
            have_span = nat_px > 0.0f && isfinite(nat_px);
            double ly1 = 0.0;
            if (wrapped) {
                if (!have_span && !(ch > 0.5f)) continue;
                top_inset = (double)(tr->rect[1] * sc) +
                    (double)ui_line_inset(pitch_px, nat_px, nat_base);
                ly0 = top_inset / (double)sc;
                // (double)float * (double)float is exact, so rel_bottom matches emit_wrapped.
                double rel_bottom = (double)tr->rect[3] * (double)sc + 0.5;
                if (isfinite(rel_bottom) && isfinite(pitch_px) && pitch_px > 0.0f) {
                    double ml = floor(rel_bottom / (double)pitch_px);
                    if ((ml + 1.0) * (double)pitch_px <= rel_bottom) ml += 1.0;
                    if (ml * (double)pitch_px > rel_bottom) ml -= 1.0;
                    if (!(ml >= 1.0)) continue;
                    double max_d = fmin(ml, (double)UINT32_MAX);
                    double ply1 = (top_inset + (max_d - 1.0) * (double)pitch_px +
                                   (double)nat_px) / (double)sc;
                    float uby = box_y, ubh = box_h, ucy = 0.0f, uch = 0.0f;
                    bool upper_ok = ui_apply_run_vspan(&uby, &ubh, ly0, ply1, have_span,
                        em.zoom_y, shift_y, has_clip, parent_y, parent_h, &ucy, &uch);
                    if (has_clip && have_span && !upper_ok) continue;
                    // Skip the NULL pre-pass when drawn=1 is already visible and the upper bound
                    // fits < 1e9; ly1 is monotone in drawn, so only bottom-overhang runs pre-count.
                    if (upper_ok && cw < 1e9f && (has_fade_y ? parent_h : uch) < 1e9f) {
                        double d1_ly1 = (top_inset + (double)nat_px) / (double)sc;
                        float dby = box_y, dbh = box_h, dcy = 0.0f, dch = 0.0f;
                        if (ui_apply_run_vspan(&dby, &dbh, ly0, d1_ly1, have_span, em.zoom_y,
                                               shift_y, has_clip, parent_y, parent_h, &dcy, &dch)) {
                            cy = dcy;
                            ch = dch;
                            single_pass_wrap = true;
                        }
                    }
                }
                if (!single_pass_wrap) {
                    uint32_t drawn = emit_wrapped(t, NULL, f, s, tr->byte_len, tr);
                    if (drawn == 0u) continue;
                    ly1 = (top_inset + (double)(drawn - 1u) * (double)pitch_px +
                           (double)nat_px) / (double)sc;
                }
            } else {
                have_span = have_span && !(trim_cap && f->cap_px > 0.0f);
                if (have_span) {
                    float line_y = tr->rect[1] * sc + (tr->rect[3] * sc - pitch_px) * 0.5f
                        + ui_line_inset(pitch_px, nat_px, nat_base);
                    ly0 = (double)line_y / (double)sc;
                    ly1 = ((double)line_y + (double)nat_px) / (double)sc;
                }
            }
            if (!single_pass_wrap &&
                !ui_apply_run_vspan(&box_y, &box_h, ly0, ly1, have_span, em.zoom_y, shift_y,
                                    has_clip, parent_y, parent_h, &cy, &ch)) continue;
        }
        // The baseline moves to a whole pixel, and the letters with it.
        const float half = 0.5f / t->scale;
        const float top = has_clip ? fmaxf(cy - half, fminf(parent_y, cy)) : cy - half;
        const float low = has_clip ? fminf(cy + ch + half, fmaxf(parent_y + parent_h, cy + ch)) : cy + ch + half;
        cy = top;
        ch = low - top;
        uint32_t slot = *clip_count;
        uint32_t clip_ix = slot;
        if (has_fade_y) {
            uint32_t feather = (uint32_t)lrintf(fminf(255.0f, tr->fade_y) * 64.0f) & 0x3FFFu;
            clip_ix |= feather << 16;
        }
        float clip_y = has_fade_y ? parent_y : cy;
        float clip_h = has_fade_y ? parent_h : ch;
        ClipRect want_clip = has_ref
            ? ui_clip_intersect_aabb(ref_clip, cx, clip_y, cw, clip_h)
            : (ClipRect){
                .rect = { cx, clip_y, cw, clip_h },
                .radii = { 0.0f, 0.0f, 0.0f, 0.0f },
            };
        if (defer_vclip && !clip_rect_valid(want_clip)) continue;
        uint32_t pol = (tr->align & UI_RUN_VIBRANT) == UI_RUN_VIBRANT ? UI_INK_VIBRANT : 0u;
        em.clip_ix = clip_ix | (pol << 30);
        float a = (float)tr->rgba[3] / 255.0f;
        em.color = (blood_f16x4){
            (_Float16)(srgb_to_lin(tr->rgba[0]) * a), (_Float16)(srgb_to_lin(tr->rgba[1]) * a),
            (_Float16)(srgb_to_lin(tr->rgba[2]) * a), (_Float16)a,
        };
        uint32_t g_start = em.n;
        uint32_t drawn = 0u;
        if (wrapped) drawn = emit_wrapped(t, &em, f, s, tr->byte_len, tr);
        else emit_line(t, &em, f, s, tr->byte_len, tr);
        if (defer_vclip && em.n == g_start) continue;
        if (single_pass_wrap && drawn != 1u) {
            double ly1 = drawn > 0u
                ? (top_inset + (double)(drawn - 1u) * (double)pitch_px +
                   (double)nat_px) / (double)t->scale
                : 0.0;
            if (drawn == 0u ||
                !ui_apply_run_vspan(&box_y, &box_h, ly0, ly1, have_span, em.zoom_y, shift_y,
                                    has_clip, parent_y, parent_h, &cy, &ch)) {
                em.n = g_start;
                continue;
            }
            if (!has_fade_y) {
                want_clip = has_ref
                    ? ui_clip_intersect_aabb(ref_clip, cx, cy, cw, ch)
                    : (ClipRect){
                        .rect = { cx, cy, cw, ch },
                        .radii = { 0.0f, 0.0f, 0.0f, 0.0f },
                    };
                if (!clip_rect_valid(want_clip)) { em.n = g_start; continue; }
            }
        }
        clips[slot] = want_clip;
        (*clip_count)++;
    }
    pthread_mutex_unlock(&t->mu);
    return em.n - start;
}

// Matches ui.engine.size_pt_to_milli in ../gpu/abi.blood for finite sizes; invalid/non-finite sizes return 0.
static uint16_t ft_size_milli(float size_pt) {
    if (!(size_pt > 0.0f) || !isfinite(size_pt)) return 0u;
    if (size_pt >= 1023.984375f) return 65535u;
    long long sm = llround((double)size_pt * 64.0);
    if (sm < 1) sm = 1;
    return (uint16_t)sm;
}

float ui_text_measure(
    UiText *t, const uint8_t *text, uint64_t text_len, float size_pt, uint32_t face, const uint8_t *family, uint64_t family_len
) {
    if (!t || !text || text_len == 0 || text_len > 1048576u) return 0.0f;
    uint16_t size_milli = ft_size_milli(size_pt);
    if (size_milli == 0u) return 0.0f;
    pthread_mutex_lock(&t->mu);
    uint32_t slot = face < UI_FACE_SLOTS ? face : 0u;
    FaceSource file = { .from = NO_FACE };
    if (family && family_len > 0 && find_spec(t, family, family_len, slot, &file)) {
        uint16_t own = spare_slot(t, &file);
        if (own != NO_SPARE) slot = own;
    }
    SizedFont *f = get_font(t, slot, size_milli);
    float w = 0.0f;
    const Shaped *shaped = NULL;
    if (f) shape(t, f, size_milli, text, (uint32_t)text_len, &w, &shaped);
    w /= t->scale;
    pthread_mutex_unlock(&t->mu);
    return w > 0.0f ? w : 0.0f;
}

static uint32_t letters_in(const uint8_t *text, uint32_t len, uint32_t from, uint32_t to) {
    uint32_t letters = 0u;
    for (uint32_t at = from; at < to; at += letter_len(text[at])) letters += !is_joined(ui_utf8_scalar_at(text, len, at));
    return letters;
}

// The carets in pixels where letters run in both directions. Where one direction ends and the other starts, the caret
// stays with the outer one. ../field/offsets.blood has the same rule for hosts without carets of their own.
static void carets_both_ways(
    const uint8_t *text, uint32_t len, const Shaped *glyphs, uint32_t n, const uint32_t *order, float width, const uint64_t *bytes, uint64_t count,
    float *out
) {
    const bool backwards = ui_starts_backwards(text, len);
    float x = 0.0f;
    for (uint32_t i = 0u; i < n;) {
        // The glyphs of a cluster stand side by side: glyphs[first] to glyphs[last] for who reads them.
        const uint32_t from = glyphs[order[i]].cluster;
        uint32_t first = order[i], last = first;
        float wide = 0.0f;
        for (; i < n && glyphs[order[i]].cluster == from; i++) {
            if (order[i] < first) first = order[i];
            if (order[i] > last) last = order[i];
            wide += glyphs[order[i]].adv;
        }
        const uint32_t to = last + 1u < n ? glyphs[last + 1u].cluster : len;
        const uint8_t level = glyphs[first].level;
        const bool has_start = first == 0u || level <= glyphs[first - 1u].level;
        const bool has_end = last + 1u == n || level < glyphs[last + 1u].level;
        const uint32_t letters = letters_in(text, len, from, to);
        uint64_t stop = 0u;
        for (uint64_t behind = count; stop < behind;) {
            const uint64_t middle = stop + (behind - stop) / 2u;
            if (bytes[middle] < from) stop = middle + 1u; else behind = middle;
        }
        for (; stop < count && bytes[stop] <= to; stop++) {
            if ((bytes[stop] == from && !has_start) || (bytes[stop] == to && !has_end)) continue;
            const float share = bytes[stop] == to ? 1.0f : (float)letters_in(text, len, from, (uint32_t)bytes[stop]) / (float)(letters ? letters : 1u);
            out[stop] = x + wide * (level % 2u ? 1.0f - share : share);
        }
        x += wide;
    }
    for (uint64_t stop = 0u; stop < count && bytes[stop] == 0u; stop++) out[stop] = backwards ? width : 0.0f;
    for (uint64_t stop = count; stop > 0u && bytes[stop - 1u] == len; stop--) out[stop - 1u] = backwards ? 0.0f : width;
}

uint64_t ui_text_carets(UiText *t, const uint8_t *text, uint64_t len, float size_pt, uint32_t face, const uint64_t *bytes, uint64_t count, float *out) {
    uint16_t size_milli = ft_size_milli(size_pt);
    if (!t || !text || len == 0u || len > 1048576u || !bytes || !out || count == 0u || size_milli == 0u) return 0u;
    for (uint64_t i = 0u; i < count; i++) if (bytes[i] > len || (i && bytes[i] < bytes[i - 1u])) return 0u;
    pthread_mutex_lock(&t->mu);
    SizedFont *f = get_font(t, face < UI_FACE_SLOTS ? face : 0u, size_milli);
    const Shaped *glyphs = NULL;
    float width = 0.0f, x = 0.0f;
    const uint32_t n = f ? shape(t, f, size_milli, text, (uint32_t)len, &width, &glyphs) : 0u;
    uint64_t done = 0u;
    const uint32_t *order = visual_order(t, glyphs, 0u, n);
    if (order) {
        carets_both_ways(text, (uint32_t)len, glyphs, n, order, width, bytes, count, out);
        for (; done < count; done++) out[done] /= t->scale;
    }
    for (uint32_t i = 0u; i < n && !order;) {
        // All glyphs of a cluster are one step, and a ligature shares its width among its letters.
        uint32_t from = glyphs[i].cluster, to = (uint32_t)len;
        float wide = 0.0f;
        for (; i < n; i++) {
            if (glyphs[i].cluster != from) { to = glyphs[i].cluster; break; }
            wide += glyphs[i].adv;
        }
        const uint32_t letters = letters_in(text, (uint32_t)len, from, to);
        uint32_t before = 0u;
        for (uint32_t at = from; done < count && bytes[done] < to; at += letter_len(text[at])) {
            for (; done < count && bytes[done] <= at; done++) out[done] = (x + wide * (float)before / (float)(letters ? letters : 1u)) / t->scale;
            if (at >= to) break;
            before += !is_joined(ui_utf8_scalar_at(text, (uint32_t)len, at));
        }
        x += wide;
    }
    while (done < count) out[done++] = width / t->scale;
    pthread_mutex_unlock(&t->mu);
    return f ? count : 0u;
}

bool ui_text_emoji(UiText *t, const uint8_t *s, uint32_t len, float px, uint32_t at[4]) {
    if (!t || !s || len == 0u) return false;
    pthread_mutex_lock(&t->mu);
    uint16_t slot = spare_for(t, ui_utf8_scalar_at(s, len, 0u), true, false);
    SizedFont *f = slot == NO_SPARE ? NULL : get_font(t, slot, ft_size_milli(px / t->scale));
    const GlyphEntry *e = NULL;
    float w = 0.0f;
    if (f && f->has != SHAPES && shape_part(t, f, slot, 0u, s, 0u, len, 0u, &w) > 0u) e = raster(t, f, t->shaped[0].gid, 0u, 0u);
    if (e) { at[0] = e->x; at[1] = e->y; at[2] = e->w; at[3] = e->h; }
    pthread_mutex_unlock(&t->mu);
    return e && e->colored && e->w > 0u;
}

bool ui_text_metrics(UiText *t, float size_pt, uint32_t face, float out[4]) {
    if (!t || !out) return false;
    uint16_t sm = ft_size_milli(size_pt);
    if (sm == 0u) return false;
    pthread_mutex_lock(&t->mu);
    SizedFont *f = get_font(t, face < UI_FACE_SLOTS ? face : 0u, sm);
    if (f) {
        out[0] = f->ascent_px / t->scale;
        out[1] = f->descent_px / t->scale;
        out[2] = fmaxf(f->line_px - f->ascent_px - f->descent_px, 0.0f) / t->scale;
        out[3] = f->cap_px / t->scale;
    }
    pthread_mutex_unlock(&t->mu);
    return f != NULL;
}


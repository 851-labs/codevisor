// The canvas of a window. ../ui_renderer.h asks it for the glyphs of a frame, one draw band after the other.
#include "canvas.h"
#include "../ui_clips.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

struct UiCanvas {
    UiRenderer *renderer;
    UiText *text;
    UiIcons *icons;
    UiPictures *pictures;
    UiExtent extent;
    ImageInst *images; // Those of the frame, with what stands in for pictures that are still on their way.
    uint32_t image_room;
};

UiCanvas *ui_canvas_create(const UiSurface *surface, UiExtent extent, void (*arrived)(void *window), void *window) {
    UiCanvas *c = calloc(1, sizeof *c);
    if (!c) return NULL;
    c->extent = extent;
    c->renderer = ui_renderer_create(surface, extent);
    c->text = ui_text_create(extent.scale);
    c->icons = ui_icons_create(c->text);
    c->pictures = c->renderer ? ui_pictures_create(c->renderer, arrived, window) : NULL;
    if (c->renderer && c->text && c->icons && c->pictures) return c;
    ui_canvas_destroy(c);
    return NULL;
}

void ui_canvas_destroy(UiCanvas *c) {
    if (!c) return;
    ui_pictures_destroy(c->pictures);
    free(c->images);
    ui_icons_destroy(c->icons);
    ui_text_destroy(c->text);
    if (c->renderer) ui_renderer_destroy(c->renderer);
    free(c);
}

bool ui_canvas_resize(UiCanvas *c, UiExtent extent) {
    if (extent.width_px == c->extent.width_px && extent.height_px == c->extent.height_px && extent.scale == c->extent.scale && extent.margin_px == c->extent.margin_px) return true;
    if (!ui_renderer_resize(c->renderer, extent)) return false;
    ui_text_set_scale(c->text, extent.scale);
    c->extent = extent;
    return true;
}
UiExtent ui_canvas_extent(const UiCanvas *c) { return c->extent; }
UiText *ui_canvas_text(UiCanvas *c) { return c->text; }
UiRenderer *ui_canvas_renderer(UiCanvas *c) { return c->renderer; }

static uint32_t shape(void *context, const UiFrame *f, uint32_t overlay, uint32_t band, GlyphInst *out, uint32_t start, uint32_t cap,
                      ClipRect *clips, uint32_t *clip_count, uint32_t clip_cap) {
    UiCanvas *c = context;
    uint32_t end = start + ui_icons_shape(c->icons, f->icons, f->icon_count, f->text, f->text_len, overlay, band,
        out, start, cap, clips, clip_count, clip_cap, f->clip_count);
    return end + ui_text_shape(c->text, f->runs, f->run_count, f->text, f->text_len, overlay, band,
        out, end, cap, clips, clip_count, clip_cap, f->clip_count);
}

static const uint8_t *atlas_of(UiAtlas *a, uint32_t *w, uint32_t *h, uint32_t *first, uint32_t *end) {
    *w = *h = a->side;
    *first = *end = 0u;
    (void)ui_atlas_take_dirty(a, first, end);
    return a->pixels;
}
static const uint8_t *covers(void *context, uint32_t *w, uint32_t *h, uint32_t *first, uint32_t *end) {
    return atlas_of(ui_text_atlas(((UiCanvas *)context)->text, false), w, h, first, end);
}
static const uint8_t *colors(void *context, uint32_t *w, uint32_t *h, uint32_t *first, uint32_t *end) {
    return atlas_of(ui_text_atlas(((UiCanvas *)context)->text, true), w, h, first, end);
}
static void send_again(void *context) {
    for (int colored = 0; colored < 2; colored++) {
        UiAtlas *a = ui_text_atlas(((UiCanvas *)context)->text, colored);
        a->dirty_from = 0u;
        a->dirty_to = a->side;
    }
}

static const ImageInst *shown_images(UiCanvas *c, const UiScene *scene) {
    if (scene->image_count > c->image_room) {
        ImageInst *grown = aligned_alloc(_Alignof(ImageInst), scene->image_count * sizeof *grown);
        if (!grown) return scene->images;
        free(c->images);
        c->images = grown;
        c->image_room = scene->image_count;
    }
    for (uint32_t i = 0; i < scene->image_count; i++) {
        c->images[i] = scene->images[i];
        c->images[i].image = ui_pictures_shown(c->pictures, scene->images[i].image);
    }
    return scene->image_count ? c->images : NULL;
}

uint64_t ui_canvas_draw(UiCanvas *c, const UiScene *scene, uint32_t clear_rgba, UiEdge edge, uint64_t flags, UiPicturesCome come) {
    ui_pictures_collect(c->pictures, scene, come);
    const UiFrame frame = {
        .quads = scene->quads, .tris = scene->tris, .images = shown_images(c, scene), .strokes = scene->strokes, .clips = scene->clips,
        .runs = scene->runs, .icons = scene->icons, .icon_count = scene->icon_count, .text = scene->text, .quad_count = scene->quad_count, .tri_count = scene->tri_count,
        .image_count = scene->image_count, .stroke_count = scene->stroke_count, .clip_count = scene->clip_count,
        .run_count = scene->run_count, .text_len = scene->text_len, .flags = flags, .clear_rgba = clear_rgba, .corner_radius = edge.radius, .shadow = edge.shadow, .dark_frame = edge.dark,
    };
    const UiGlyphSource source = { .context = c, .shape = shape, .atlas = covers, .invalidate = send_again, .color_atlas = colors };
    (void)ui_text_begin_frame(c->text);
    uint64_t took = ui_renderer_draw(c->renderer, &frame, &source);
    // Letters are missing when an atlas got full on the way. With an empty and larger one they all fit.
    for (int more = 0; more < 2 && took && ui_text_begin_frame(c->text); more++) took += ui_renderer_draw(c->renderer, &frame, &source);
    return took;
}

static void put32(uint8_t *to, uint32_t n) { for (int i = 0; i < 4; i++) to[i] = (uint8_t)(n >> (24 - i * 8)); }
static uint32_t crc(uint32_t c, const uint8_t *bytes, size_t len) {
    for (size_t i = 0; i < len; i++) {
        c ^= bytes[i];
        for (int k = 0; k < 8; k++) c = c & 1u ? 0xEDB88320u ^ (c >> 1) : c >> 1;
    }
    return c;
}
static bool put_chunk(FILE *f, const char *kind, const uint8_t *bytes, uint32_t len) {
    uint8_t head[8], tail[4];
    put32(head, len);
    for (int i = 0; i < 4; i++) head[4 + i] = (uint8_t)kind[i];
    put32(tail, ~crc(crc(~0u, head + 4, 4u), bytes, len));
    return fwrite(head, 1u, 8u, f) == 8u && fwrite(bytes, 1u, len, f) == len && fwrite(tail, 1u, 4u, f) == 4u;
}

// The last frame as a PNG that isn't compressed: it is for tools, which compress it better anyway.
bool ui_canvas_save_png(UiCanvas *c, const char *path) {
    const uint32_t w = c->extent.width_px, h = c->extent.height_px;
    const size_t row = (size_t)w * 4u + 1u, size = (size_t)w * h * 4u;
    uint8_t *pixels = malloc(size), *data = malloc(2u + h * (row + 5u) + 4u);
    // One stored block for each row.
    bool good = pixels && data && row <= 0xFFFFu && ui_renderer_read(c->renderer, pixels, size);
    FILE *f = good ? fopen(path, "wb") : NULL;
    good = good && f;
    if (good) {
        uint8_t *at = data;
        uint32_t a = 1u, b = 0u;
        *at++ = 0x78; *at++ = 0x01;
        for (uint32_t y = 0; y < h; y++) {
            const uint16_t n = (uint16_t)row, not = (uint16_t)~n;
            const uint8_t head[5] = { y + 1u == h, (uint8_t)n, (uint8_t)(n >> 8), (uint8_t)not, (uint8_t)(not >> 8) };
            for (int i = 0; i < 5; i++) *at++ = head[i];
            uint8_t *line = at;
            *at++ = 0;
            for (uint32_t x = 0; x < w; x++, at += 4) {
                const uint8_t *p = pixels + ((size_t)y * w + x) * 4u;
                for (int i = 0; i < 3; i++) at[i] = p[3] ? (uint8_t)fminf(255.0f, roundf(p[2 - i] * 255.0f / p[3])) : 0u;
                at[3] = p[3];
            }
            for (size_t i = 0; i < row; i++) { a = (a + line[i]) % 65521u; b = (b + a) % 65521u; }
        }
        put32(at, b << 16 | a);
        at += 4;
        uint8_t head[13] = { [8] = 8, [9] = 6 };
        put32(head, w);
        put32(head + 4, h);
        good = fwrite("\x89PNG\r\n\x1a\n", 1u, 8u, f) == 8u && put_chunk(f, "IHDR", head, 13u)
            && put_chunk(f, "IDAT", data, (uint32_t)(at - data)) && put_chunk(f, "IEND", data, 0u);
    }
    if (f) good = fclose(f) == 0 && good;
    free(pixels);
    free(data);
    return good;
}

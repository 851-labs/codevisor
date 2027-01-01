// The frame of a window, which the app draws itself on Linux: round corners, a shadow, the edges that change its size, and
// the buttons, which lie in the toolbar of the app and have its look.
#include "desktop.h"
#include "../ui_clips.h"
#include <math.h>
#include <string.h>

// The round buttons of the toolbar are 38 points wide. These are quieter.
#define BUTTON 28.0f
// Closer at the left, where a sidebar has buttons of its own beside them. `Look.caption_insets` knows both.
#define LEFT_STEP 28.0f
#define RIGHT_STEP 32.0f
#define BUTTON_INSET 12.0f
#define SYMBOL 11.0f
#define BAND 230u // Above everything of the app.
#define EDGE_INSIDE 3.0f
#define EDGE_CORNER 18.0f // How far a corner reaches along both sides.

typedef struct { float x, y, w, h; } Box;
static bool has(Box b, float x, float y) { return x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h; }

// Which buttons there are on each side, from the outside in. See settings.c.
static struct { FramePart left[3], right[3]; } sides = { .right = { PART_CLOSE, PART_MAXIMIZE, PART_MINIMIZE } };

// As GNOME writes it: "close,minimize:maximize" has two on the left. True when something changed.
bool frame_set_buttons(const char *layout) {
    const typeof(sides) before = sides;
    memset(&sides, 0, sizeof sides);
    const char *middle = strchr(layout, ':');
    FramePart right[3] = { 0 };
    uint32_t left_n = 0u, right_n = 0u;
    for (const char *at = layout; *at;) {
        const size_t len = strcspn(at, ",:");
        const FramePart part = len == 5u && !memcmp(at, "close", len) ? PART_CLOSE : len == 8u && !memcmp(at, "minimize", len) ? PART_MINIMIZE
            : len == 8u && !memcmp(at, "maximize", len) ? PART_MAXIMIZE : PART_APP;
        const bool on_left = middle && at < middle;
        if (part != PART_APP && on_left && left_n < 3u) sides.left[left_n++] = part;
        if (part != PART_APP && !on_left && right_n < 3u) right[right_n++] = part;
        at += len;
        if (*at) at++;
    }
    for (uint32_t i = 0; i < right_n; i++) sides.right[i] = right[right_n - 1u - i];
    return memcmp(&before, &sides, sizeof sides) != 0;
}

bool frame_floats(const Window *w) { return w->desktop && !w->capsule_inset && w->fill == FILLS_NOTHING && !(w->lacks & LACKS_SHADOW); }
float frame_margin(const Window *w) {
    if (!frame_floats(w)) return 0.0f;
    // A whole number of pixels, or the window lies between them and gets blurred.
    for (float margin = FRAME_MARGIN; margin >= FRAME_MARGIN - 12.0f; margin -= 1.0f) {
        const float px = margin * w->scale;
        if (fabsf(px - roundf(px)) < 0.001f) return margin;
    }
    return FRAME_MARGIN;
}

static bool has_buttons(const Window *w) { return w->desktop && w->fill != FILLS_SCREEN && w->role != WINDOW_PANEL && w->role != WINDOW_OVERLAY; }
// An auxiliary window can only be closed.
static bool offers(const Window *w, FramePart part) {
    if (part == PART_CLOSE) return true;
    return w->role != WINDOW_AUXILIARY && ((part == PART_MINIMIZE && !(w->lacks & LACKS_MINIMIZE)) || (part == PART_MAXIMIZE && !(w->lacks & LACKS_MAXIMIZE)));
}
static uint32_t count(const Window *w, const FramePart side[3]) {
    uint32_t n = 0u;
    for (uint32_t i = 0; i < 3u; i++) n += offers(w, side[i]);
    return n;
}
uint64_t frame_look(const Window *w) {
    return has_buttons(w) ? (uint64_t)count(w, sides.left) << 48 | (uint64_t)count(w, sides.right) << 52 : 0u;
}
static float width_of(const Window *w) { return (float)w->w_16 / 16.0f; }
static float height_of(const Window *w) { return (float)w->h_16 / 16.0f; }

// The place of each button that there is, one after the other. False after the last.
static bool next_button(const Window *w, uint32_t *at, FramePart *part, Box *box) {
    while (*at < 6u) {
        const uint32_t i = (*at)++;
        const FramePart *side = i < 3u ? sides.left : sides.right;
        *part = side[i % 3u];
        if (!offers(w, *part)) continue;
        uint32_t before = 0u;
        for (uint32_t k = 0; k < i % 3u; k++) before += offers(w, side[k]);
        const float from = BUTTON_INSET + (float)before * (i < 3u ? LEFT_STEP : RIGHT_STEP);
        *box = (Box){ i < 3u ? from : width_of(w) - from - BUTTON, (FRAME_TOOLBAR - BUTTON) / 2.0f, BUTTON, BUTTON };
        return true;
    }
    return false;
}

static WindowEdge edge_at(const Window *w, float x, float y) {
    const float width = width_of(w), height = height_of(w);
    if (!w->desktop || w->fill != FILLS_NOTHING) return EDGE_NONE;
    if (x >= EDGE_INSIDE && y >= EDGE_INSIDE && x < width - EDGE_INSIDE && y < height - EDGE_INSIDE) return EDGE_NONE;
    WindowEdge edge = EDGE_NONE;
    if (y < EDGE_CORNER) edge |= EDGE_TOP; else if (y >= height - EDGE_CORNER) edge |= EDGE_BOTTOM;
    if (x < EDGE_CORNER) edge |= EDGE_LEFT; else if (x >= width - EDGE_CORNER) edge |= EDGE_RIGHT;
    return edge;
}
FrameSpot frame_at(const Window *w, float x, float y) {
    const WindowEdge edge = edge_at(w, x, y);
    if (edge) return (FrameSpot){ PART_EDGE, edge };
    FramePart part;
    Box box;
    for (uint32_t i = 0; has_buttons(w) && next_button(w, &i, &part, &box);) if (has(box, x, y)) return (FrameSpot){ part, EDGE_NONE };
    return (FrameSpot){ PART_APP, EDGE_NONE };
}
uint32_t frame_cursor(WindowEdge edge) {
    switch ((uint32_t)edge) {
        case EDGE_TOP: case EDGE_BOTTOM: return UI_CURSOR_RESIZE_NS;
        case EDGE_LEFT: case EDGE_RIGHT: return UI_CURSOR_RESIZE_EW;
        case EDGE_TOP | EDGE_LEFT: case EDGE_BOTTOM | EDGE_RIGHT: return CURSOR_NWSE;
        default: return CURSOR_NESW;
    }
}

void frame_press(Window *w, FramePart button) {
    switch (button) {
        case PART_CLOSE: window_push(w, (HostEvent){ .kind = UI_INBOX_EV_QUIT, .t_ns = host_now() }); break;
        case PART_MINIMIZE: w->desktop->minimize(w); break;
        case PART_MAXIMIZE: w->desktop->fill(w, w->fill == FILLS_WORKSPACE ? FILLS_NOTHING : FILLS_WORKSPACE); break;
        case PART_APP: case PART_EDGE: break;
    }
}

// ---- Drawing

// The scene of the app with that of the frame after it. One frame is made at a time.
static struct { void *at; size_t room; } joined[3];
static void *join(uint32_t which, const void *app, uint64_t app_n, uint32_t own_n, size_t size) {
    const size_t need = ((size_t)app_n + own_n) * size;
    if (joined[which].room < need) {
        void *grown = aligned_alloc(64u, (need * 3u / 2u + 63u) & ~(size_t)63u);
        if (!grown) return NULL;
        free(joined[which].at);
        joined[which].at = grown;
        joined[which].room = need;
    }
    if (app_n) memcpy(joined[which].at, app, (size_t)app_n * size);
    return joined[which].at;
}
static blood_f16x4 gray(bool light, float alpha) {
    const _Float16 ink = (_Float16)(light ? 0.0f : alpha);
    return (blood_f16x4){ ink, ink, ink, (_Float16)alpha };
}

void frame_draw(Window *w, UiScene *scene) {
    if (!has_buttons(w)) return;
    static const char names[] = "xmark" "minus" "square" "square.on.square";
    static const struct { uint32_t from, len; } symbols[] = { [PART_CLOSE] = { 0u, 5u }, [PART_MINIMIZE] = { 5u, 5u }, [PART_MAXIMIZE] = { 10u, 6u } };
    const uint32_t n = count(w, sides.left) + count(w, sides.right), names_len = sizeof names - 1u;
    QuadInst *quads = join(0u, scene->quads, scene->quad_count, n, sizeof *quads);
    IconRun *icons = join(1u, scene->icons, scene->icon_count, n, sizeof *icons);
    uint8_t *text = join(2u, scene->text, scene->text_len, names_len, 1u);
    if (!quads || !icons || !text || scene->text_len > UINT32_MAX - names_len) return;
    memcpy(text + scene->text_len, names, names_len);
    const uint8_t ink = w->light ? 0u : 255u;
    FramePart part;
    Box b;
    for (uint32_t at = 0; next_button(w, &at, &part, &b);) {
        const bool over = w->hover == (int)part, down = over && w->press.state == PRESS_BUTTON;
        QuadInst *q = &quads[scene->quad_count++];
        *q = (QuadInst){ .rect = { b.x, b.y, b.w, b.h }, .flags = UI_FLAG_OVERLAY | 1u | BAND << UI_FLAG_DRAW_BAND_SHIFT, .fill = gray(w->light, down ? 0.18f : over ? 0.10f : 0.0f) };
        const _Float16 r = (_Float16)(BUTTON / 2.0f);
        q->radii = (blood_f16x4){ r, r, r, r };
        const bool back = part == PART_MAXIMIZE && w->fill == FILLS_WORKSPACE;
        icons[scene->icon_count++] = (IconRun){
            .rect = { b.x, b.y, b.w, b.h }, .byte_off = (uint32_t)scene->text_len + (back ? 16u : symbols[part].from), .byte_len = back ? 16u : symbols[part].len,
            .size_milli = (uint16_t)lroundf((part == PART_MAXIMIZE ? SYMBOL - 1.0f : SYMBOL) * 64.0f),
            .kind = (uint8_t)(UI_ICON_SYMBOL | UI_ICON_OVERLAY | (BAND & 15u) << UI_ICON_BAND_LO_SHIFT), .weight = (uint8_t)(BAND & 0xF0u),
            .rgba = { ink, ink, ink, w->focus == WINDOW_FOCUSED || over ? 216u : 90u },
        };
    }
    scene->quads = quads;
    scene->icons = icons;
    scene->text = text;
    scene->text_len += names_len;
}

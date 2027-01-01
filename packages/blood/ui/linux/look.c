// How a window looks: as the person set their desktop, or as the app says. See ../look.blood.
#include "desktop.h"
#include <math.h>
#include <string.h>

enum { LOOK_FLOATS = 128 }; // 32 colors.
#define LOOK_READ (1uLL << 31)
// Where some of the colors are in ui.SystemColors.
enum { COLOR_ACCENT = 19, COLOR_SELECTED = 20, COLOR_SELECTED_TEXT = 23, COLOR_FOCUS = 25 };

static bool follows_dark(void) {
    if (settings()->scheme != SCHEME_ANY) return settings()->scheme == SCHEME_DARK;
    // What people set where no desktop asks them.
    const char *theme = getenv("GTK_THEME");
    return theme && strstr(theme, "dark");
}
float window_zoom(const Window *w) { return w->ui_scale * (w->desktop == &wayland_desktop ? settings()->text_scale : 1.0f); }

void window_restyle(Window *w, const Settings *before) {
    const float zoom = window_zoom(w);
    if (zoom != 0.0f && before->text_scale != settings()->text_scale) window_rezoom(w, zoom * before->text_scale / settings()->text_scale);
    window_push(w, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = host_now() });
}

// ---- The colors that follow from the accent, in the way of macOS

static float encoded(float c) { return c <= 0.0031308f ? c * 12.92f : 1.055f * powf(c, 1.0f / 2.4f) - 0.055f; }
static float decoded(float c) { return c <= 0.04045f ? c / 12.92f : powf((c + 0.055f) / 1.055f, 2.4f); }
static void put_color(float *colors, uint32_t slot, const float rgb[3], float times, float white, float alpha) {
    for (uint32_t i = 0; i < 3u; i++) colors[slot * 4u + i] = decoded(fminf(encoded(rgb[i]) * times + white, 1.0f));
    colors[slot * 4u + 3u] = alpha;
}
static void put_accent(float *colors, bool light) {
    const float *from = settings()->accent, bright = 0.2126f * from[0] + 0.7152f * from[1] + 0.0722f * from[2];
    if (from[3] == 0.0f) return;
    // White words lie on it, and need three times as much light as what is around them.
    const float keep = bright > 0.3f ? 0.3f / bright : 1.0f, rgb[3] = { from[0] * keep, from[1] * keep, from[2] * keep };
    put_color(colors, COLOR_ACCENT, rgb, 1.0f, 0.0f, 1.0f);
    put_color(colors, COLOR_SELECTED, rgb, light ? 0.86f : 0.79f, 0.0f, 1.0f);
    put_color(colors, COLOR_SELECTED_TEXT, rgb, 0.3f, light ? 0.7f : 0.25f, 1.0f);
    put_color(colors, COLOR_FOCUS, rgb, light ? 0.95f : 0.9f, light ? 0.0f : 0.1f, 0.5f);
}

// ---- What the app asks

// For tests and pictures.
static bool look_forced(const char *word) {
    const char *all = getenv("MISO_LOOK");
    const size_t len = strlen(word);
    for (const char *at = all; at && (at = strstr(at, word)); at += len) {
        if ((at == all || strchr(", ", at[-1])) && (!at[len] || strchr(", ", at[len]))) return true;
    }
    return false;
}

uint64_t blood_ui_look(uint64_t host, float *colors, uint64_t count) {
    BORROW(w, host);
    if (!w || !colors || count < LOOK_FLOATS) return 0;
    if (w->desktop) settings_meet();
    if (w->desktop && w->appearance == APPEARANCE_SYSTEM) w->light = !follows_dark();
    memset(colors, 0, LOOK_FLOATS * sizeof *colors); // The app has the others itself.
    if (!w->capsule_inset) w->backdrop = BACKDROP_CONTENT;
    uint64_t flags = LOOK_READ | LOOK_KEYBOARD_NAVIGATION;
    // A window without a screen looks the same for everyone.
    flags |= w->desktop ? (uint64_t)settings()->double_click_ms << 32 | settings()->look : 500uLL << 32 | LOOK_OVERLAY_SCROLLERS;
    if (w->desktop) put_accent(colors, w->light);
    if (!w->light) flags |= LOOK_DARK;
    if (w->focus == WINDOW_FOCUSED && !look_forced("inactive")) flags |= LOOK_KEY | LOOK_ACTIVE;
    if (look_forced("legacy-scrollers")) flags &= ~(uint64_t)LOOK_OVERLAY_SCROLLERS;
    static const struct { const char *word; uint32_t flag; } forced[] = {
        { "contrast", LOOK_CONTRAST }, { "reduce-motion", LOOK_REDUCE_MOTION }, { "reduce-transparency", LOOK_REDUCE_TRANSPARENCY },
        { "differentiate", LOOK_DIFFERENTIATE }, { "full-screen", LOOK_NO_BUTTONS },
    };
    for (size_t i = 0; i < sizeof forced / sizeof *forced; i++) if (look_forced(forced[i].word)) flags |= forced[i].flag;
    if (w->desktop) {
        const uint64_t buttons = frame_look(w);
        flags |= buttons ? buttons : LOOK_NO_BUTTONS;
    }
    return flags;
}
uint64_t blood_ui_key_layout(uint64_t host, uint32_t *out, uint64_t count) {
    BORROW(w, host);
    return w && out && w->desktop && keys_layout(out, count) ? 1u : 0u;
}
uint64_t blood_ui_set_theme(uint64_t host, uint64_t light) {
    BORROW(w, host);
    if (!w || light > 1u) return 0;
    w->light = light != 0u;
    return 1;
}
uint64_t blood_ui_set_appearance(uint64_t host, uint64_t mode) {
    BORROW(w, host);
    if (!w || mode > APPEARANCE_DARK) return 0;
    w->appearance = (WindowAppearance)mode;
    if (w->appearance != APPEARANCE_SYSTEM) w->light = w->appearance == APPEARANCE_LIGHT;
    window_push(w, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = host_now() });
    return 1;
}

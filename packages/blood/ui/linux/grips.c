// The grips of a guest: see grips.h. Each is a round drop whose tip points at the text.
#include "grips.h"
#include "../ui_clips.h"
#include <math.h>
#include <string.h>

static const float blue[3] = { 0.0f, 0.195f, 1.0f }; // That of the app, where the desktop has no accent.

bool grips_feel(const GuestGrips *g, float zoom, float x, float y) {
    for (uint32_t i = 0; i < g->count; i++) {
        const float across = x * zoom - g->grips[i].x, down = y * zoom - g->grips[i].y, size = (float)GUEST_GRIP_SIZE;
        if (hypotf(across - fminf(fmaxf(across, 0.0f), size), down - fminf(fmaxf(down, 0.0f), size)) <= (float)GUEST_GRIP_REACH) return true;
    }
    return false;
}

// What is in the scene, with room for a few more. One frame is made at a time.
typedef struct { void *at; size_t room; } Rows;
static void *with_more(Rows *r, const void *from, uint64_t count, uint32_t more, size_t size) {
    const size_t need = ((size_t)count + more) * size;
    if (from == r->at && r->room >= need) return r->at;
    if (r->room < need) {
        const size_t room = (need * 3u / 2u + 63u) & ~(size_t)63u;
        void *grown = aligned_alloc(64u, room);
        if (!grown) return NULL;
        if (count) memcpy(grown, from, (size_t)count * size);
        free(r->at);
        *r = (Rows){ grown, room };
    } else if (count) memcpy(r->at, from, (size_t)count * size);
    return r->at;
}
void grips_draw(const GuestGrips *g, UiScene *scene, float x, float y, float zoom, uint32_t flags, uint32_t clip) {
    static Rows quad_rows, tri_rows;
    if (!g->count) return;
    QuadInst *quads = with_more(&quad_rows, scene->quads, scene->quad_count, MOST_GUEST_GRIPS, sizeof *quads);
    TriInst *tris = quads ? with_more(&tri_rows, scene->tris, scene->tri_count, MOST_GUEST_GRIPS, sizeof *tris) : NULL;
    if (!tris) return;
    scene->quads = quads;
    scene->tris = tris;
    const uint32_t under = ui_draw_band(flags), band = under < UI_MAX_DRAW_BAND ? under + 1u : under;
    const uint32_t over = (flags & UI_FLAG_OVERLAY) | band << UI_FLAG_DRAW_BAND_SHIFT;
    const float *const color = settings()->accent[3] != 0.0f ? settings()->accent : blue;
    for (uint32_t i = 0; i < g->count; i++) {
        const GuestGrip *grip = &g->grips[i];
        const float size = (float)GUEST_GRIP_SIZE / zoom, left = x + grip->x / zoom, top = y + grip->y / zoom, alpha = fminf(fmaxf(grip->strength, 0.0f), 1.0f);
        const blood_f16x4 ink = { (_Float16)(color[0] * alpha), (_Float16)(color[1] * alpha), (_Float16)(color[2] * alpha), (_Float16)alpha };
        if (alpha == 0.0f) continue;
        // The caret points up, so its drop hangs from the tip, and its sides touch the round part at right angles.
        const float half = size / 2.0f, r = grip->side == GUEST_GRIP_CARET ? size / (1.0f + sqrtf(2.0f)) : half;
        const _Float16 round = (_Float16)r, sharp = (_Float16)0.0f;
        quads[scene->quad_count++] = (QuadInst){
            .rect = { left + half - r, top + size - 2.0f * r, 2.0f * r, 2.0f * r }, .flags = over | UI_FLAG_CLIP_INDEX | clip << 16u, .fill = ink,
            .radii = { grip->side == GUEST_GRIP_END ? sharp : round, grip->side == GUEST_GRIP_START ? sharp : round, round, round },
        };
        if (grip->side != GUEST_GRIP_CARET) continue;
        const float side = r / sqrtf(2.0f);
        tris[scene->tri_count++] = (TriInst){
            .a = { left + half, top }, .b = { left + half + side, top + side }, .c = { left + half - side, top + side }, .ink_a = ink, .ink_b = ink, .ink_c = ink,
            .meta = { clip, over, 0u, 0u },
        };
    }
}

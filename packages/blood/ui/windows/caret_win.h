#pragma once
// A beat is an opaque half-float tag. Typing moves it, restarting the lit half of the cycle.
typedef struct {
    enum { CARET_STEADY, CARET_LIT, CARET_DARK } phase;
    uint16_t beat;
    uint32_t index;
    blood_f16x4 ink;
} WinCaret;

static uint32_t last_caret(const QuadInst *quads, uint32_t count) {
    if (quads)
        for (uint32_t i = count; i; i--)
            if (quads[i - 1].flags & 128u)
                return i - 1;
    return UINT32_MAX;
}

static WinCaret next_caret(WinCaret old, const QuadInst *quads, uint32_t index) {
    if (index == UINT32_MAX)
        return (WinCaret){0};
    uint16_t shadow[4];
    memcpy(shadow, &quads[index].shadow, sizeof shadow);
    if (!shadow[2])
        return (WinCaret){0};
    return (WinCaret){.phase = old.beat == shadow[2] ? old.phase : CARET_LIT,
                      .beat = shadow[2],
                      .index = index,
                      .ink = quads[index].fill};
}

static void paint_caret(WinCaret caret, QuadInst *quads) {
    if (caret.phase != CARET_STEADY)
        quads[caret.index].fill = caret.phase == CARET_DARK ? (blood_f16x4){0} : caret.ink;
}

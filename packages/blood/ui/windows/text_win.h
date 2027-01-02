// Windows text shaping, measurement and glyph atlas.
#pragma once
#include "../ui_host_abi.h"
#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#ifdef __cplusplus
extern "C" {
#endif

// TextRun.face slots 0..3 are system sans (regular/medium/semibold/bold), 4 mono, 5 light sans,
// 6 tabular-digits mono, 7/8/11 italic, bold italic and medium italic, 9 internal Windows icon font (lowered IconRuns); UI_FACE_USER..UI_FACE_SLOTS-1 are app-registered faces.
#define UI_FACE_MONO         4u
#define UI_FACE_LIGHT        5u
#define UI_FACE_TABULAR_MONO 6u
#define UI_FACE_ITALIC       7u
#define UI_FACE_BOLD_ITALIC  8u
#define UI_FACE_OUTLINE      10u // Internal span starts with the weight byte, then the symbol name.
#define UI_FACE_ICON         9u
#define UI_FACE_MEDIUM_ITALIC 11u
#define UI_FACE_USER         16u
#define UI_FACE_SLOTS        256u
static inline uint32_t ui_win_sanitize_caller_face(uint32_t face) {
    if (face > UI_FACE_BOLD_ITALIC && face < UI_FACE_USER && face != UI_FACE_MEDIUM_ITALIC) return 0u;
    return face < UI_FACE_SLOTS ? face : 0u;
}
// TextRun.align: bits 0..1 horizontal align (0..2), bits 4..5 backdrop polarity, bit 7 overlay.
#ifndef UI_RUN_ON_LIGHT
#define UI_RUN_ON_LIGHT      0x10u
#endif
#ifndef UI_RUN_ON_DARK
#define UI_RUN_ON_DARK       0x20u
#endif
#define UI_RUN_OVERLAY       0x80u
// QuadInst.flags, ImageInst.flags, TriInst.meta[1], and StrokeInst.meta[2] overlay bit.
#define UI_FLAG_OVERLAY      4u
#define UI_ATLAS_DIM         2048u
#define UI_ICON_ATLAS_DIM    1024u
#ifndef UI_NO_CLIP
#define UI_NO_CLIP           0xFFFFFFFFu
#endif

// Portable IEEE-754 binary16 packers avoiding compiler-rt __truncsfhf2 libcalls on Windows MSVC.
static inline uint16_t ui_f32_to_f16_bits(float f) {
    uint32_t u = 0u;
    memcpy(&u, &f, 4u);
    uint32_t sign = (u >> 16) & 0x8000u;
    uint32_t exp  = (u >> 23) & 0xFFu;
    uint32_t mant = u & 0x7FFFFFu;
    if (exp == 0xFFu) return (uint16_t)(sign | 0x7C00u | (mant ? 0x0200u : 0u));
    int32_t new_exp = (int32_t)exp - 127 + 15;
    if (new_exp >= 31) return (uint16_t)(sign | 0x7C00u);
    if (new_exp <= 0) {
        if (new_exp < -10) return (uint16_t)sign;
        mant |= 0x800000u;
        uint32_t shift = (uint32_t)(14 - new_exp);
        uint32_t round_bit = 1u << (shift - 1u);
        return (uint16_t)(sign | ((mant + round_bit) >> shift));
    }
    uint32_t h = sign | ((uint32_t)new_exp << 10) | (mant >> 13);
    if ((mant & 0x1000u) != 0u && ((mant & 0x0FFFu) != 0u || (h & 1u) != 0u)) h++;
    return (uint16_t)h;
}

// Portable IEEE-754 binary16 unpacker avoiding compiler-rt __extendhfsf2 libcalls on Windows MSVC.
static inline float ui_f16_bits_to_f32(uint16_t h) {
    uint32_t sign = ((uint32_t)h & 0x8000u) << 16;
    uint32_t exp  = ((uint32_t)h >> 10) & 0x1Fu;
    uint32_t mant = (uint32_t)h & 0x03FFu;
    uint32_t u;
    if (exp == 0u) {
        if (mant == 0u) {
            u = sign;
        } else {
            uint32_t e = 0u;
            while ((mant & 0x0400u) == 0u) { mant <<= 1; e++; }
            mant &= 0x03FFu;
            u = sign | ((127u - 14u - e) << 23) | (mant << 13);
        }
    } else if (exp == 0x1Fu) {
        u = sign | 0x7F800000u | (mant << 13);
    } else {
        u = sign | ((exp + (127u - 15u)) << 23) | (mant << 13);
    }
    float f = 0.0f;
    memcpy(&f, &u, 4u);
    return f;
}

static inline blood_f16x2 ui_f16x2(float a, float b) {
    uint16_t bits[2] = { ui_f32_to_f16_bits(a), ui_f32_to_f16_bits(b) };
    blood_f16x2 out;
    memcpy(&out, bits, sizeof(out));
    return out;
}

static inline blood_f16x4 ui_f16x4(float a, float b, float c, float d) {
    uint16_t bits[4] = {
        ui_f32_to_f16_bits(a), ui_f32_to_f16_bits(b),
        ui_f32_to_f16_bits(c), ui_f32_to_f16_bits(d)
    };
    blood_f16x4 out;
    memcpy(&out, bits, sizeof(out));
    return out;
}

static inline float ui_win_srgb_to_lin(uint8_t c) {
    float s = (float)c / 255.0f;
    return s <= 0.04045f ? s / 12.92f : powf((s + 0.055f) / 1.055f, 2.4f);
}

// -----------------------------------------------------------------------------
// DirectWrite R8 2048x2048 grayscale 1x1 subpixel glyph atlas (text_win.c)
// -----------------------------------------------------------------------------
typedef struct UiText UiText;

UiText        *ui_text_create(float scale);
void           ui_text_destroy(UiText *t);
void           ui_text_set_scale(UiText *t, float scale);
void           ui_text_begin_frame(UiText *t);
bool           ui_text_register_face(UiText *t, uint32_t face, const uint8_t *spec, uint64_t spec_len, uint32_t weight);
bool           ui_text_has_icon_face(const UiText *t);
bool           ui_text_has_icon_glyph(const UiText *t, uint32_t codepoint);
// Returns DWRITE_FONT_STYLE (0 normal, 1 oblique, 2 italic) for a registered slot, or UINT32_MAX if unset.
uint32_t       ui_text_face_style(const UiText *t, uint32_t face);
uint32_t       ui_text_shape(
    UiText *t,
    const TextRun *runs, uint32_t run_count,
    const uint8_t *text_bytes, uint64_t text_len,
    bool overlay,
    GlyphInst *out, uint32_t start, uint32_t cap,
    ClipRect *clips, uint32_t *clip_count, uint32_t clip_cap, uint32_t frame_clips
);
uint32_t       ui_text_shape_band(
    UiText *t,
    const TextRun *runs, uint32_t run_count,
    const uint8_t *text_bytes, uint64_t text_len,
    bool overlay, uint32_t want_band,
    GlyphInst *out, uint32_t start, uint32_t cap,
    ClipRect *clips, uint32_t *clip_count, uint32_t clip_cap, uint32_t frame_clips
);
bool           ui_text_take_dirty(UiText *t, uint32_t *y0, uint32_t *y1);
const uint8_t *ui_text_atlas(const UiText *t);
// The icons with colors of their own: RGBA8, premultiplied after it was encoded as sRGB. NULL until there is one.
const uint8_t *ui_text_icon_atlas(const UiText *t);
bool           ui_text_take_dirty_icons(UiText *t, uint32_t *y0, uint32_t *y1);
// Forces the entire atlas dirty (e.g., after D3D12 device-removed recovery rebuilds the GPU atlas).
void           ui_text_mark_all_dirty(UiText *t);
// Restores a dirty row span [y0, y1) when an atlas upload command list aborts before submission.
void           ui_text_mark_dirty_range(UiText *t, uint32_t y0, uint32_t y1);
// Enables or disables the lazily allocated 2048x2048 RGBA8 ClearType 3x1 companion atlas.
// Toggling invalidates cached glyphs so no entry is left with an empty companion slot.
void           ui_text_set_cleartype(UiText *t, bool enabled);
// Returns the RGBA8 companion atlas, or NULL (0 bytes allocated) until ClearType is enabled and
// at least one non-icon ClearType glyph has been rasterized.
const uint8_t *ui_text_atlas_rgba(const UiText *t);
bool           ui_text_take_dirty_rgba(UiText *t, uint32_t *y0, uint32_t *y1);
void           ui_text_mark_dirty_rgba_range(UiText *t, uint32_t y0, uint32_t y1);
// Optional caller-owned bitset (1 bit per emitted GlyphInst index) written by ui_text_shape* to
// flag glyphs eligible for ClearType (non-icon, non-PUA/symbol/emoji, unzoomed, has 3x1 bitmap).
void           ui_text_set_ct_mask(UiText *t, uint32_t *bits, uint32_t bit_cap);

// DirectWrite ClearType blend parameters resolved from IDWriteRenderingParams (per-monitor when
// hmonitor is non-NULL, otherwise the system default) and IDWriteGlyphRunAnalysis::GetAlphaBlendParams.
typedef struct UiClearTypeParams {
    float gamma;                       // DirectWrite blend gamma (default 1.8)
    float enhanced_contrast;           // DirectWrite ClearType enhanced contrast (default 0.5)
    float grayscale_enhanced_contrast; // DirectWrite grayscale enhanced contrast (default 1.0)
    float cleartype_level;             // 0.0 (grayscale) .. 1.0 (full ClearType)
    bool  bgr;               // true when pixel geometry is DWRITE_PIXEL_GEOMETRY_BGR
    bool  flat;              // true when pixel geometry is DWRITE_PIXEL_GEOMETRY_FLAT
} UiClearTypeParams;

bool           ui_text_query_cleartype_params(const UiText *t, void *hmonitor, UiClearTypeParams *out);
float          ui_text_measure(
    UiText *t, float scale,
    const uint8_t *text, uint64_t text_len,
    float size_pt, uint32_t weight,
    const uint8_t *family, uint64_t family_len
);
// Fills `out[0..count)` with logical-point caret x offsets for non-decreasing UTF-8 byte stops.
// Returns `count` on success, or 0 on invalid input, short `out_cap`, RTL/bidi, or over-cap lines.
uint64_t       ui_text_field_offsets(
    UiText *t, float scale,
    const uint8_t *text, uint64_t text_len,
    float size_pt, uint32_t face,
    const uint64_t *bytes, uint64_t count,
    float *out, uint64_t out_cap
);
// out[0..4] = ascent, descent (positive), leading, cap height in points.
bool           ui_text_font_metrics(UiText *t, float size_pt, uint32_t face, float out[4]);
// Returns cumulative shaped-glyph cache hits and misses (reshapes).
void           ui_text_shape_stats(const UiText *t, uint64_t *hits, uint64_t *misses);

bool ui_text_has_outline(const uint8_t *name, size_t len);

#ifdef __cplusplus
}
#endif

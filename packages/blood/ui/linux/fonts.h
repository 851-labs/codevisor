// Fonts of the system, through Fontconfig.
#pragma once
#include <fontconfig/fontconfig.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>
#include <strings.h>

// The longest path of a font.
#define FONT_PATH 1024

static inline bool ui_fc_name_matches(FcPattern *m, const char *object, const char *want) {
    FcChar8 *got = NULL;
    for (int i = 0; FcPatternGetString(m, object, i, &got) == FcResultMatch; i++) {
        if (got && strcasecmp((const char *)got, want) == 0) return true;
    }
    return false;
}

static inline bool ui_fc_is_variable(FcPattern *m) {
#ifdef FC_VARIABLE
    FcBool is_var = FcFalse;
    if (FcPatternGetBool(m, FC_VARIABLE, 0, &is_var) == FcResultMatch && is_var == FcTrue)
        return true;
#else
    (void)m;
#endif
    return false;
}

// Rejects negative FC_INDEX (such as variable-master instance id 0x8000) because FT_New_Face
// treats negative indices as format probes rather than loadable faces.
static inline bool ui_fc_copy_file(
    FcPattern *m, char *path, size_t cap, int *index_out
) {
    FcChar8 *file = NULL;
    int face_ix = 0;
    if (FcPatternGetString(m, FC_FILE, 0, &file) != FcResultMatch || !file) return false;
    if (FcPatternGetInteger(m, FC_INDEX, 0, &face_ix) != FcResultMatch) face_ix = 0;
    if (face_ix < 0) return false;
    int nw = snprintf(path, cap, "%s", (const char *)file);
    if (nw <= 0 || (size_t)nw >= cap) return false;
    if (index_out) *index_out = face_ix;
    return true;
}

// Matches a family at 'weight' and 'slant'; 'exact' requires FC_FAMILY to equal 'name'.
static inline bool ui_fc_find_styled(
    const char *name, int weight, int slant, bool exact,
    char *path, size_t cap, int *index_out
) {
    FcPattern *pat = FcPatternBuild(NULL, FC_FAMILY, FcTypeString, (const FcChar8 *)name,
                                    FC_WEIGHT, FcTypeInteger, weight,
                                    FC_SLANT, FcTypeInteger, slant, (char *)NULL);
    if (!pat) return false;
    FcConfigSubstitute(NULL, pat, FcMatchPattern);
    FcDefaultSubstitute(pat);
    FcResult res = FcResultNoMatch;
    FcPattern *m = FcFontMatch(NULL, pat, &res);
    bool ok = res == FcResultMatch && m != NULL &&
              (!exact || ui_fc_name_matches(m, FC_FAMILY, name)) &&
              ui_fc_copy_file(m, path, cap, index_out);
    if (m) FcPatternDestroy(m);
    FcPatternDestroy(pat);
    return ok;
}

static inline bool ui_fc_find_family(
    const char *name, int weight, bool exact, char *path, size_t cap, int *index_out
) {
    return ui_fc_find_styled(name, weight, FC_SLANT_ROMAN, exact, path, cap, index_out);
}

// The face nearest to the family `name` that has `letter`, with colored letters when `colored`, and a bold one when
// `bold` and there is one.
static inline bool ui_fc_find_letter(
    const char *name, uint32_t letter, bool colored, bool bold, char *path, size_t cap, int *index_out
) {
    FcCharSet *set = FcCharSetCreate();
    FcPattern *pat = FcPatternBuild(NULL, FC_FAMILY, FcTypeString, (const FcChar8 *)name, (char *)NULL);
    bool ok = false;
    if (set && pat && FcCharSetAddChar(set, letter) && FcPatternAddCharSet(pat, FC_CHARSET, set)) {
        FcPatternAddBool(pat, FC_COLOR, colored ? FcTrue : FcFalse);
        if (bold) FcPatternAddInteger(pat, FC_WEIGHT, FC_WEIGHT_BOLD);
        FcConfigSubstitute(NULL, pat, FcMatchPattern);
        FcDefaultSubstitute(pat);
        FcResult res = FcResultNoMatch;
        FcPattern *m = FcFontMatch(NULL, pat, &res);
        FcCharSet *has = NULL;
        FcBool in_color = FcFalse;
        if (m) FcPatternGetBool(m, FC_COLOR, 0, &in_color);
        ok = m && FcPatternGetCharSet(m, FC_CHARSET, 0, &has) == FcResultMatch && FcCharSetHasChar(has, letter) &&
             (in_color == FcTrue) == colored && ui_fc_copy_file(m, path, cap, index_out);
        if (m) FcPatternDestroy(m);
    }
    if (set) FcCharSetDestroy(set);
    if (pat) FcPatternDestroy(pat);
    return ok;
}

// Omits FcConfigSubstitute(..., FcMatchPattern) so pattern rules cannot inject a default FC_FAMILY
// that outranks FC_POSTSCRIPT_NAME, while keeping FcDefaultSubstitute + FcFontMatch ranking
// (FC_FONTVERSION, FC_VARIABLE=false, FC_ORDER). Rejects FC_VARIABLE=true masters even
// when no static face shares the name.
static inline bool ui_fc_find_postscript(
    const char *name, char *path, size_t cap, int *index_out
) {
    FcPattern *pat = FcPatternBuild(NULL, FC_POSTSCRIPT_NAME, FcTypeString, (const FcChar8 *)name,
                                    (char *)NULL);
    if (!pat) return false;
#ifdef FC_VARIABLE
    if (!FcPatternAddBool(pat, FC_VARIABLE, FcFalse)) {
        FcPatternDestroy(pat);
        return false;
    }
#endif
    FcDefaultSubstitute(pat);
    FcResult res = FcResultNoMatch;
    FcPattern *m = FcFontMatch(NULL, pat, &res);
    bool ok = res == FcResultMatch && m != NULL &&
              ui_fc_name_matches(m, FC_POSTSCRIPT_NAME, name) &&
              !ui_fc_is_variable(m) &&
              ui_fc_copy_file(m, path, cap, index_out);
    if (m) FcPatternDestroy(m);
    FcPatternDestroy(pat);
    return ok;
}

// Resolves a non-path face spec: bare generic alias ("monospace", "sans-serif", "serif",
// "system-ui") first so a literal PostScript name such as "Monospace" cannot shadow it and ignore
// 'weight' (and to skip two extra queries), then exact family, then exact PostScript name.
static inline bool ui_fc_resolve_name(
    const char *name, int weight, char *path, size_t cap, int *index_out
) {
    static const char *const generics[] = { "monospace", "sans-serif", "serif", "system-ui" };
    for (size_t i = 0; i < 4u; i++) {
        if (strcasecmp(name, generics[i]) == 0)
            return ui_fc_find_family(generics[i], weight, false, path, cap, index_out);
    }
    return ui_fc_find_family(name, weight, true, path, cap, index_out) ||
           ui_fc_find_postscript(name, path, cap, index_out);
}

// The rules of Unicode's annex 9 for letters that run in both directions: P2, P3, W1 to W7, N0 to N2, I1 and I2. Marks
// that set a direction by hand have no effect.
#include "directions.h"
#include "../ui_ime.h"
#include <hb.h>

typedef enum {
    LEFT, RIGHT, ARABIC,               // Letters.
    DIGIT, ARABIC_DIGIT,
    SIGN, MONEY, SEPARATOR,            // Parts of a number: - and +, $ and %, a comma and a colon.
    MARK, NEUTRAL,
    NOTHING,                           // Without a direction or a width, and the later bytes of a letter.
} Class;

static bool within(uint32_t c, uint32_t from, uint32_t to) { return c >= from && c <= to; }

static Class class_of_ascii(uint32_t c) {
    if (within(c | 0x20u, 'a', 'z')) return LEFT;
    if (within(c, '0', '9')) return DIGIT;
    switch (c) {
    case '+': case '-': return SIGN;
    case '#': case '$': case '%': return MONEY;
    case ',': case '.': case '/': case ':': return SEPARATOR;
    default: return c < 9u || within(c, 0x0Eu, 0x1Bu) || c == 0x7Fu ? NOTHING : NEUTRAL;
    }
}

// Letters and punctuation of the blocks that run from the right to the left.
static Class class_of_block(uint32_t c) {
    if (within(c, 0x0600u, 0x07BFu) || within(c, 0x0860u, 0x08FFu) || within(c, 0xFB50u, 0xFDCFu) || within(c, 0xFDF0u, 0xFDFCu) ||
        within(c, 0xFE70u, 0xFEFEu) || within(c, 0x10D00u, 0x10D3Fu) || within(c, 0x10EC0u, 0x10EFFu) || within(c, 0x10F30u, 0x10F6Fu) ||
        within(c, 0x1EC70u, 0x1ECBFu) || within(c, 0x1ED00u, 0x1ED4Fu) || within(c, 0x1EE00u, 0x1EEFFu)) return ARABIC;
    if (within(c, 0x0590u, 0x085Fu) || within(c, 0xFB1Du, 0xFB4Fu) || within(c, 0x10800u, 0x10FFFu) || within(c, 0x1E800u, 0x1EFFFu)) return RIGHT;
    return NEUTRAL;
}

static Class class_of(uint32_t c) {
    if (c < 0x80u) return class_of_ascii(c);
    if (c == 0x200Eu) return LEFT;
    if (c == 0x200Fu) return RIGHT;
    if (c == 0x061Cu) return ARABIC;
    if (c == 0xA0u || c == 0x060Cu || c == 0x202Fu || c == 0x2044u) return SEPARATOR;
    if (c == 0x207Au || c == 0x207Bu || c == 0x208Au || c == 0x208Bu || c == 0x2212u) return SIGN;
    if (c == 0xB0u || c == 0xB1u || c == 0x066Au || within(c, 0x2030u, 0x2034u)) return MONEY;
    if (c == 0xB2u || c == 0xB3u || c == 0xB9u || c == 0x2070u || within(c, 0x2074u, 0x2079u) || within(c, 0x2080u, 0x2089u) ||
        within(c, 0x06F0u, 0x06F9u)) return DIGIT;
    if (within(c, 0x0600u, 0x0605u) || within(c, 0x0660u, 0x0669u) || c == 0x066Bu || c == 0x066Cu || c == 0x06DDu) return ARABIC_DIGIT;
    const Class block = class_of_block(c);
    switch (hb_unicode_general_category(hb_unicode_funcs_get_default(), c)) {
    case HB_UNICODE_GENERAL_CATEGORY_NON_SPACING_MARK:
    case HB_UNICODE_GENERAL_CATEGORY_ENCLOSING_MARK: return MARK;
    case HB_UNICODE_GENERAL_CATEGORY_CONTROL:
    case HB_UNICODE_GENERAL_CATEGORY_FORMAT: return NOTHING;
    case HB_UNICODE_GENERAL_CATEGORY_CURRENCY_SYMBOL: return block == NEUTRAL ? MONEY : block;
    case HB_UNICODE_GENERAL_CATEGORY_UPPERCASE_LETTER:
    case HB_UNICODE_GENERAL_CATEGORY_LOWERCASE_LETTER:
    case HB_UNICODE_GENERAL_CATEGORY_TITLECASE_LETTER:
    case HB_UNICODE_GENERAL_CATEGORY_MODIFIER_LETTER:
    case HB_UNICODE_GENERAL_CATEGORY_OTHER_LETTER:
    case HB_UNICODE_GENERAL_CATEGORY_SPACING_MARK:
    case HB_UNICODE_GENERAL_CATEGORY_DECIMAL_NUMBER:
    case HB_UNICODE_GENERAL_CATEGORY_LETTER_NUMBER: return block == NEUTRAL ? LEFT : block;
    default: return block;
    }
}

static uint32_t after(const uint8_t *s, uint32_t len, uint32_t at) {
    const uint32_t next = at + (s[at] < 0x80u ? 1u : s[at] < 0xE0u ? 2u : s[at] < 0xF0u ? 3u : 4u);
    return next < len ? next : len;
}

bool ui_runs_backwards(const uint8_t *s, uint32_t len) {
    for (uint32_t at = 0u; at < len; at = after(s, len, at)) {
        // Nothing before U+0590 does, and its first byte is the first that matters.
        if (s[at] < 0xD6u) continue;
        const uint32_t c = ui_utf8_scalar_at(s, len, at);
        if (c == 0x200Fu || class_of_block(c) != NEUTRAL) return true;
    }
    return false;
}

bool ui_starts_backwards(const uint8_t *s, uint32_t len) {
    for (uint32_t at = 0u; at < len; at = after(s, len, at)) {
        const Class is = class_of(ui_utf8_scalar_at(s, len, at));
        if (is <= ARABIC) return is != LEFT;
    }
    return false;
}

// W1 to W3: a mark is what it stands on, and a digit after an Arabic letter is an Arabic one.
static void join_marks(uint8_t *at, uint32_t len, Class side) {
    Class before = side, letter = side;
    for (uint32_t i = 0u; i < len; i++) {
        if (at[i] == NOTHING) continue;
        Class is = at[i] == MARK ? before : at[i];
        before = is;
        if (is <= ARABIC) letter = is;
        else if (is == DIGIT && letter == ARABIC) is = ARABIC_DIGIT;
        at[i] = is == ARABIC ? RIGHT : is;
    }
}

// W4 and W5: what stands between two digits, or beside one, belongs to the number.
static void join_numbers(uint8_t *at, uint32_t len) {
    Class before = NOTHING;
    for (uint32_t i = 0u; i < len; i++) {
        if (at[i] == NOTHING) continue;
        if (at[i] == SIGN || at[i] == SEPARATOR) {
            uint32_t next = i + 1u;
            while (next < len && at[next] == NOTHING) next++;
            const bool joins = before == DIGIT || (before == ARABIC_DIGIT && at[i] == SEPARATOR);
            if (joins && next < len && at[next] == before) at[i] = before;
        }
        before = at[i];
    }
    bool beside = false;
    for (uint32_t i = 0u; i < len; i++) {
        if (at[i] == NOTHING) continue;
        beside = at[i] == DIGIT || (at[i] == MONEY && beside);
        if (beside) at[i] = DIGIT;
    }
    beside = false;
    for (uint32_t i = len; i-- > 0u;) {
        if (at[i] == NOTHING) continue;
        beside = at[i] == DIGIT || (at[i] == MONEY && beside);
        if (beside) at[i] = DIGIT;
    }
}

// W6 and W7: what is left of them is neutral, and a number after a letter that runs to the right is as one.
static void settle_numbers(uint8_t *at, uint32_t len, Class side) {
    Class letter = side;
    for (uint32_t i = 0u; i < len; i++) {
        if (at[i] == SIGN || at[i] == MONEY || at[i] == SEPARATOR) at[i] = NEUTRAL;
        else if (at[i] == LEFT || at[i] == RIGHT) letter = at[i];
        else if (at[i] == DIGIT && letter == LEFT) at[i] = LEFT;
    }
}

// Brackets within brackets. What lies deeper is as any other sign.
enum { DEEPEST = 63 };
typedef struct { uint32_t opens, closes; } Pair;

// What closes the bracket `c`, or 0 when it opens none.
static uint32_t closing(uint32_t c) {
    hb_unicode_funcs_t *const letters = hb_unicode_funcs_get_default();
    if (c < 0x80u) return c == '(' ? ')' : c == '[' ? ']' : c == '{' ? '}' : 0u;
    const uint32_t other = hb_unicode_mirroring(letters, c);
    return other != c && hb_unicode_general_category(letters, c) == HB_UNICODE_GENERAL_CATEGORY_OPEN_PUNCTUATION ? other : 0u;
}

// The direction that letters between two places have: the one of the paragraph if any does, NEUTRAL without letters.
static Class within_pair(const uint8_t *at, Pair pair, Class side) {
    Class found = NEUTRAL;
    for (uint32_t i = pair.opens + 1u; i < pair.closes; i++) {
        if (at[i] == NEUTRAL || at[i] == NOTHING) continue;
        found = at[i] == LEFT ? LEFT : RIGHT;
        if (found == side) break;
    }
    return found;
}

// N0 for one pair: both run as the paragraph, unless what is in them and what is before them both run the other way.
static void settle_pair(uint8_t *at, Pair pair, Class side) {
    const Class inside = within_pair(at, pair, side);
    if (inside == NEUTRAL) return;
    Class before = side;
    for (uint32_t i = pair.opens; inside != side && i-- > 0u;) {
        if (at[i] == NEUTRAL || at[i] == NOTHING) continue;
        before = at[i] == LEFT ? LEFT : RIGHT;
        break;
    }
    at[pair.opens] = at[pair.closes] = inside != side && before == inside ? inside : side;
}

// N0. An outer pair comes before those in it, which then see its direction.
static void settle_brackets(const uint8_t *s, uint8_t *at, uint32_t len, Class side) {
    struct { uint32_t at, sign; } open[DEEPEST];
    Pair pairs[DEEPEST];
    uint32_t depth = 0u, count = 0u;
    for (uint32_t i = 0u; i < len; i++) {
        if (at[i] != NEUTRAL) continue;
        const uint32_t c = ui_utf8_scalar_at(s, len, i), sign = closing(c);
        if (sign && depth < DEEPEST && count + depth < DEEPEST) open[depth++] = (typeof(open[0])){ i, sign };
        uint32_t match = depth;
        while (!sign && match > 0u && open[match - 1u].sign != c) match--;
        if (!sign && match > 0u) {
            depth = match - 1u;
            uint32_t place = count++;
            for (; place > 0u && pairs[place - 1u].opens > open[depth].at; place--) pairs[place] = pairs[place - 1u];
            pairs[place] = (Pair){ open[depth].at, i };
        }
        if (depth > 0u) continue;
        for (uint32_t k = 0u; k < count; k++) settle_pair(at, pairs[k], side);
        count = 0u;
    }
    for (uint32_t k = 0u; k < count; k++) settle_pair(at, pairs[k], side);
}

// N1 and N2: spaces and punctuation run as their neighbors do, and as the paragraph when those don't agree.
static void settle_neutrals(uint8_t *at, uint32_t len, Class side) {
    Class before = side;
    for (uint32_t i = 0u; i < len;) {
        if (at[i] != NEUTRAL && at[i] != NOTHING) { before = at[i++] == LEFT ? LEFT : RIGHT; continue; }
        uint32_t next = i;
        while (next < len && (at[next] == NEUTRAL || at[next] == NOTHING)) next++;
        const Class behind = next == len ? side : at[next] == LEFT ? LEFT : RIGHT;
        for (; i < next; i++) if (at[i] == NEUTRAL) at[i] = before == behind ? before : side;
    }
}

void ui_levels(const uint8_t *s, uint32_t len, uint8_t *at) {
    for (uint32_t i = 0u; i < len;) {
        const uint32_t next = after(s, len, i);
        at[i] = class_of(ui_utf8_scalar_at(s, len, i));
        while (++i < next) at[i] = NOTHING;
    }
    const bool backwards = ui_starts_backwards(s, len);
    const Class side = backwards ? RIGHT : LEFT;
    join_marks(at, len, side);
    join_numbers(at, len);
    settle_numbers(at, len, side);
    settle_brackets(s, at, len, side);
    settle_neutrals(at, len, side);
    uint8_t level = backwards ? 1u : 0u;
    for (uint32_t i = 0u; i < len; i++) {
        if (at[i] == RIGHT) level = 1u;
        else if (at[i] != NOTHING) level = at[i] == LEFT && !backwards ? 0u : 2u;
        at[i] = level;
    }
}

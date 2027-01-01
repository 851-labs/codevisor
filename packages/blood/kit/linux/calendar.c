// How this desktop writes dates and times, for `kit.mac_calendar`: one fact on each line, as mac_calendar.m has them.
// And what its clock shows, for `kit.local_clock`.
#define _GNU_SOURCE
#include <langinfo.h>
#include <locale.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include "../pickers/records_gen.h"

typedef struct { char text[4096]; size_t len; } Facts;

static void add(Facts *f, const char *text) {
    size_t n = strlen(text);
    if (f->len + n + 1 >= sizeof f->text) return;
    memcpy(f->text + f->len, text, n);
    f->len += n;
    f->text[f->len++] = '\n';
}
static void add_number(Facts *f, int n) {
    char text[16];
    snprintf(text, sizeof text, "%d", n);
    add(f, text);
}
// The first letter of a name, however many bytes it has.
static void add_letter(Facts *f, const char *name) {
    char text[8] = { name[0] };
    for (size_t n = 1; n < 4 && ((unsigned char)name[n] & 0xC0) == 0x80; n++) text[n] = name[n];
    add(f, text);
}
// The order of day, month and year, in the letters of Unicode's patterns.
static void add_date(Facts *f, const char *format) {
    char text[64] = "";
    size_t len = 0;
    for (; *format && len + 2 < sizeof text; format++) {
        char c = *format;
        if (c == '%') {
            format++;
            while (*format == '-' || *format == 'E' || *format == 'O' || *format == '0') format++;
            if (!*format) break;
            c = *format == 'd' || *format == 'e' ? 'd' : *format == 'm' ? 'M' : *format == 'y' || *format == 'Y' ? 'y' : 0;
            // `D` and others stand for a whole date.
            if (!c) { strcpy(text, "M/d/y"); break; }
        }
        text[len++] = c;
        text[len] = 0;
    }
    add(f, text);
}

static bool has_halves(const char *hours) { return strstr(hours, "%I") || strstr(hours, "%r") || strstr(hours, "%p"); }

uint64_t kit_calendar_facts(uint8_t *out, uint64_t cap) {
    locale_t own = newlocale(LC_TIME_MASK, "", (locale_t)0);
    if (!own) own = newlocale(LC_TIME_MASK, "C.UTF-8", (locale_t)0);
    if (!own) return 0;
    Facts f = { .len = 0 };
    for (int i = 0; i < 12; i++) add(&f, nl_langinfo_l(MON_1 + i, own));
    for (int i = 0; i < 12; i++) add(&f, nl_langinfo_l(ALTMON_1 + i, own));
    for (int i = 0; i < 7; i++) add(&f, nl_langinfo_l(DAY_1 + i, own));
    for (int i = 0; i < 7; i++) add_letter(&f, nl_langinfo_l(ABDAY_1 + i, own));
    // Counted from the day that the locale's week was defined with, which is a Sunday or a Monday.
    int first = (unsigned char)*nl_langinfo_l(_NL_TIME_FIRST_WEEKDAY, own) - 1;
    if ((intptr_t)nl_langinfo_l(_NL_TIME_WEEK_1STDAY, own) == 19971201) first++;
    add_number(&f, (first % 7 + 7) % 7);
    const char *date = nl_langinfo_l(D_FMT, own), *hours = nl_langinfo_l(T_FMT, own);
    bool month_first = strstr(date, "%m") && (!strstr(date, "%d") || strstr(date, "%m") < strstr(date, "%d"));
    bool half = has_halves(hours);
    add_date(&f, date);
    add(&f, month_first ? "EEEE, MMMM d, y" : "EEEE d MMMM y");
    add(&f, "MMMM y");
    add(&f, half ? "h:mm a" : "HH:mm");
    const char *am = nl_langinfo_l(AM_STR, own), *pm = nl_langinfo_l(PM_STR, own);
    add(&f, *am ? am : "AM");
    add(&f, *pm ? pm : "PM");
    freelocale(own);
    time_t seconds = time(NULL);
    struct tm now;
    if (!localtime_r(&seconds, &now)) return 0;
    add_number(&f, now.tm_year + 1900);
    add_number(&f, now.tm_mon + 1);
    add_number(&f, now.tm_mday);
    add_number(&f, now.tm_hour);
    add_number(&f, now.tm_min);
    // No line end after the last one.
    f.len--;
    if (f.len > cap) return 0;
    memcpy(out, f.text, f.len);
    return f.len;
}

// Whether the person's clock has 24 hours.
bool kit_clock_is_24h(void) {
    locale_t own = newlocale(LC_TIME_MASK, "", (locale_t)0);
    if (!own) return true;
    const bool half = has_halves(nl_langinfo_l(T_FMT, own));
    freelocale(own);
    return !half;
}

static int64_t offset_at(time_t at) {
    struct tm there;
    return localtime_r(&at, &there) ? there.tm_gmtoff : 0;
}
// How far the person's clock is ahead of UTC, from five years ago to a year from now. Nothing tells when a clock changes,
// so this looks at every day, and then for the second.
uint64_t kit_utc_offsets(UtcOffset *out, uint64_t cap) {
    enum { DAY = 86400 };
    tzset(); // The person may have travelled.
    const time_t now = time(NULL), end = now + 366 * DAY;
    time_t at = now - (time_t)5 * 366 * DAY;
    uint64_t n = 0;
    if (cap) out[n++] = (UtcOffset){ .since = at, .seconds = offset_at(at) };
    for (; at < end && n && n < cap; at += DAY) {
        const int64_t next = offset_at(at + DAY);
        if (next == out[n - 1u].seconds) continue;
        time_t before = at, after = at + DAY;
        while (after - before > 1) {
            const time_t middle = before + (after - before) / 2;
            if (offset_at(middle) == next) after = middle;
            else before = middle;
        }
        out[n++] = (UtcOffset){ .since = after, .seconds = next };
    }
    return n;
}

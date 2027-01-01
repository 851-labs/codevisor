// The 50 lines read by calendar_from, and the local clock at each UTC transition.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <time.h>
#include "../pickers/records_gen.h"

bool kit_clock_is_24h(void) {
    WCHAR value[4];
    return !GetLocaleInfoEx(NULL, LOCALE_ITIME, value, 4) || value[0] == L'1';
}

typedef struct { char text[4096]; size_t len; bool failed; } Facts;

static void add(Facts *f, const WCHAR *value) {
    int n = WideCharToMultiByte(CP_UTF8, 0, value, -1, f->text + f->len,
                                (int)(sizeof f->text - f->len), NULL, NULL);
    if (!n || f->len + n > sizeof f->text) { f->failed = true; return; }
    f->len += n;
    f->text[f->len - 1] = '\n';
}

static void field(Facts *f, LCTYPE key, const WCHAR *fallback) {
    WCHAR value[128];
    add(f, GetLocaleInfoEx(NULL, key, value, 128) > 1 ? value : fallback);
}

static void number(Facts *f, unsigned n) {
    WCHAR value[16];
    swprintf(value, 16, L"%u", n);
    add(f, value);
}

uint64_t kit_calendar_facts(uint8_t *out, uint64_t cap) {
    Facts f = {0};
    for (int i = 0; i < 12; i++) field(&f, (LOCALE_SMONTHNAME1 + i) | LOCALE_RETURN_GENITIVE_NAMES, L"");
    for (int i = 0; i < 12; i++) field(&f, LOCALE_SMONTHNAME1 + i, L"");
    // Windows starts with Monday. The kit starts with Sunday.
    for (int i = 0; i < 7; i++) field(&f, LOCALE_SDAYNAME1 + (i + 6) % 7, L"");
    for (int i = 0; i < 7; i++) field(&f, LOCALE_SSHORTESTDAYNAME1 + (i + 6) % 7, L"");
    WCHAR value[4];
    number(&f, GetLocaleInfoEx(NULL, LOCALE_IFIRSTDAYOFWEEK, value, 4) ? (value[0] - L'0' + 1) % 7 : 0);
    // Translate the user's date order to the kit's field names.
    WCHAR order = GetLocaleInfoEx(NULL, LOCALE_IDATE, value, 4) ? value[0] : L'0';
    add(&f, order == L'2' ? L"y/M/d" : order == L'1' ? L"d/M/y" : L"M/d/y");
    add(&f, order == L'2' ? L"EEEE y MMMM d" : order == L'1' ? L"EEEE d MMMM y" : L"EEEE, MMMM d, y");
    add(&f, order == L'2' ? L"y MMMM" : L"MMMM y");
    add(&f, kit_clock_is_24h() ? L"HH:mm" : L"h:mm a");
    field(&f, LOCALE_S1159, L"AM");
    field(&f, LOCALE_S2359, L"PM");
    SYSTEMTIME now;
    GetLocalTime(&now);
    number(&f, now.wYear);
    number(&f, now.wMonth);
    number(&f, now.wDay);
    number(&f, now.wHour);
    number(&f, now.wMinute);
    if (f.failed || f.len - 1 > cap) return 0;
    memcpy(out, f.text, f.len - 1);
    return f.len - 1;
}

// Express UTC and local calendar fields in the same units to include date rollovers.
typedef struct {
    DYNAMIC_TIME_ZONE_INFORMATION location;
    TIME_ZONE_INFORMATION rules;
    WORD year;
} Zone;

static int64_t offset_at(Zone *zone, int64_t at) {
    const int64_t ticks = (at + 11644473600LL) * 10000000;
    FILETIME file = { (DWORD)ticks, (DWORD)(ticks >> 32) };
    SYSTEMTIME utc, local;
    if (!FileTimeToSystemTime(&file, &utc)) return 0;
    if (zone->year != utc.wYear) {
        if (!GetTimeZoneInformationForYear(utc.wYear, &zone->location, &zone->rules)) return 0;
        zone->year = utc.wYear;
    }
    if (!SystemTimeToTzSpecificLocalTime(&zone->rules, &utc, &local)
        || !SystemTimeToFileTime(&local, &file)) return 0;
    return ((((int64_t)file.dwHighDateTime << 32) | file.dwLowDateTime) - ticks) / 10000000;
}

// Match the Linux clock's range and resolve each change to the second.
uint64_t kit_utc_offsets(UtcOffset *out, uint64_t cap) {
    Zone zone = {0};
    if (!cap || GetDynamicTimeZoneInformation(&zone.location) == TIME_ZONE_ID_INVALID) return 0;
    enum { DAY = 86400 };
    const int64_t now = time(NULL), end = now + 366 * DAY;
    int64_t at = now - 5 * 366 * DAY;
    out[0] = (UtcOffset){ .since = at, .seconds = offset_at(&zone, at) };
    uint64_t n = 1;
    for (; at < end && n < cap; at += DAY) {
        const int64_t next = offset_at(&zone, at + DAY);
        if (next == out[n - 1].seconds) continue;
        int64_t before = at, after = at + DAY;
        while (after - before > 1) {
            const int64_t middle = before + (after - before) / 2;
            if (offset_at(&zone, middle) == next) after = middle;
            else before = middle;
        }
        out[n++] = (UtcOffset){ .since = after, .seconds = next };
    }
    return n;
}

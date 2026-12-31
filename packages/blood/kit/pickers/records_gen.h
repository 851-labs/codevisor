// Generated from mac_calendar.blood: ./b headers writes it.
#ifndef KIT_RECORDS_GEN_H
#define KIT_RECORDS_GEN_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct UtcOffset {
    int64_t since;
    int64_t seconds;
} UtcOffset;
_Static_assert(sizeof(UtcOffset) == 16, "UtcOffset: size");
_Static_assert(_Alignof(UtcOffset) == 8, "UtcOffset: align");
_Static_assert(offsetof(UtcOffset, since) == 0, "UtcOffset.since: offset");
_Static_assert(offsetof(UtcOffset, seconds) == 8, "UtcOffset.seconds: offset");

#endif

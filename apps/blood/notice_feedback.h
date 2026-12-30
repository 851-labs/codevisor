#include <stdbool.h>
#include <stdint.h>

typedef struct {
    uint64_t revision;
    uint64_t state;
    bool failed;
    double started;
} BloodNoticeFeedback;

static inline uint64_t BloodTestStart(BloodNoticeFeedback *value, double now) {
    if (value->state == 1) return 0;
    value->started = now;
    value->state = 1;
    return ++value->revision;
}

static inline void BloodTestEnd(BloodNoticeFeedback *value, uint64_t revision, bool accepted) {
    if (value->state == 1 && value->revision == revision) value->state = accepted ? 2 : 3;
}

static inline uint64_t BloodNoticeResult(BloodNoticeFeedback *value, double now) {
    if (value->state == 1 && now - value->started >= 15) value->state = 5;
    uint64_t result = value->state;
    if (result > 1) value->state = 0;
    if (result || !value->failed) return result;
    value->failed = false;
    return 4;
}

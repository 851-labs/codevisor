#import "../notice_feedback.h"
#include <assert.h>

int main(void) {
    BloodNoticeFeedback value = {0};
    assert(BloodNoticeResult(&value, 0) == 0);
    uint64_t first = BloodTestStart(&value, 50);
    assert(first && !BloodTestStart(&value, 51));
    assert(BloodNoticeResult(&value, 64.99) == 1);
    assert(BloodNoticeResult(&value, 65) == 5);
    uint64_t second = BloodTestStart(&value, 65);
    assert(second && first != second);
    BloodTestEnd(&value, first, true);
    assert(BloodNoticeResult(&value, 66) == 1);
    BloodTestEnd(&value, second, false);
    BloodTestEnd(&value, second, true);
    assert(BloodNoticeResult(&value, 66) == 3);
    assert(BloodNoticeResult(&value, 67) == 0);
    uint64_t third = BloodTestStart(&value, 70);
    value.failed = true;
    BloodTestEnd(&value, third, true);
    assert(BloodNoticeResult(&value, 70) == 2);
    assert(BloodNoticeResult(&value, 70) == 4);
    assert(BloodNoticeResult(&value, 70) == 0);
    return 0;
}

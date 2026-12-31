// Two windows can ask for a file at the same time, and both call it their first question.
#include "harness.h"

void ui_shell_test_answer(uint64_t host, uint32_t token, NSData *paths);

static void answer(uint64_t host, const char *path) {
    ui_shell_test_answer(host, 1u, [NSData dataWithBytes:path length:strlen(path)]);
}

static bool got(uint64_t host, const char *path) {
    uint8_t out[64];
    uint64_t n = blood_ui_answers(host, 1u, out, sizeof out);
    return n == strlen(path) && memcmp(out, path, n) == 0;
}

int main(void) {
    @autoreleasepool {
        start();
        uint64_t other = open_window();
        answer(g_host, "/one");
        answer(other, "/two");
        CHECK(got(g_host, "/one"), "a window got the file of another");
        CHECK(got(other, "/two"));
        CHECK(got(g_host, "") && got(other, ""), "an answer is given once");
        // Nobody asks for it once the window is gone.
        answer(other, "/two");
        blood_ui_close(other);
        CHECK(got(other, ""));
        answer(other, "/late");
        CHECK(got(other, ""));
        puts("ok");
    }
    return 0;
}

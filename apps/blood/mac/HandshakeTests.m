#import <Foundation/Foundation.h>
#include <sys/socket.h>
#include <unistd.h>
#undef NDEBUG
#include <assert.h>

NSInteger BloodPollPacket(int fd, uint8_t *buffer, size_t capacity, size_t *count, uint64_t now, uint64_t deadline);

static void TestComplete(void) {
    int pair[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, pair) == 0);
    uint8_t buffer[40] = {0};
    size_t count = 0;
    assert(BloodPollPacket(pair[0], buffer, sizeof(buffer), &count, 0, 100) == 0);
    assert(write(pair[1], "{\"x\":", 5) == 5);
    assert(BloodPollPacket(pair[0], buffer, sizeof(buffer), &count, 1, 100) == 0 && count == 5);
    assert(write(pair[1], "1}\n", 3) == 3);
    assert(BloodPollPacket(pair[0], buffer, sizeof(buffer), &count, 99, 100) == 1);
    assert(count == 8 && memcmp(buffer, "{\"x\":1}\n", count) == 0);
    close(pair[0]);
    close(pair[1]);
}

static void Reject(const char *bytes, size_t capacity, uint64_t now) {
    int pair[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, pair) == 0);
    uint8_t buffer[40] = {0};
    size_t count = 0;
    assert(write(pair[1], bytes, strlen(bytes)) == (ssize_t)strlen(bytes));
    assert(shutdown(pair[1], SHUT_WR) == 0);
    assert(BloodPollPacket(pair[0], buffer, capacity, &count, now, 100) == -1);
    close(pair[0]);
    close(pair[1]);
}

static void TestTimedOut(void) {
    int pair[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, pair) == 0);
    uint8_t buffer[40] = {0};
    size_t count = 0;
    for (uint64_t t = 0; t < 100; t += 10) {
        assert(write(pair[1], " ", 1) == 1);
        assert(BloodPollPacket(pair[0], buffer, sizeof(buffer), &count, t, 100) == 0);
    }
    assert(count == 10);
    assert(write(pair[1], "{}\n", 3) == 3);
    assert(BloodPollPacket(pair[0], buffer, sizeof(buffer), &count, 100, 100) == -1);
    assert(count == 10);
    close(pair[0]);
    close(pair[1]);
}

int main(void) {
    TestComplete();
    TestTimedOut();
    Reject("{}", 40, 2);
    Reject("{", 40, 50);
    Reject("{}\n{}\n", 40, 1);
    Reject("{}\n", 2, 10);
    Reject("{}\n", 40, 101);
    Reject("\n", 40, 3);
    Reject("", 40, 3);
    return 0;
}

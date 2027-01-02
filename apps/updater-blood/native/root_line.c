#include "text.h"

#ifdef __APPLE__
#include <poll.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

int64_t codevisor_ask_root(
    const uint8_t *path, size_t path_length, const uint8_t *word, size_t word_length, uint8_t *answer, size_t room
) {
    struct sockaddr_un place = {.sun_family = AF_UNIX};
    if (path_length >= sizeof place.sun_path) return -1;
    memcpy(place.sun_path, path, path_length);
    int line = socket(AF_UNIX, SOCK_STREAM, 0);
    if (line < 0) return -1;
    int noSignal = 1;
    uid_t owner = (uid_t)-1;
    gid_t group = (gid_t)-1;
    ssize_t count = -1;
    setsockopt(line, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, sizeof noSignal);
    if (connect(line, (struct sockaddr *)&place, sizeof place) == 0 && getpeereid(line, &owner, &group) == 0
        && owner == 0 && write(line, word, word_length) == (ssize_t)word_length)
        count = read(line, answer, room);
    close(line);
    return count;
}

int32_t codevisor_has_news(int32_t line, int32_t patience_ms) {
    struct pollfd watched = {.fd = line, .events = POLLIN};
    return poll(&watched, 1, patience_ms) > 0 ? 1 : 0;
}
#else
int64_t codevisor_ask_root(
    const uint8_t *path, size_t path_length, const uint8_t *word, size_t word_length, uint8_t *answer, size_t room
) {
    (void)path; (void)path_length; (void)word; (void)word_length; (void)answer; (void)room;
    return -1;
}

int32_t codevisor_has_news(int32_t line, int32_t patience_ms) {
    (void)line; (void)patience_ms;
    return 0;
}
#endif

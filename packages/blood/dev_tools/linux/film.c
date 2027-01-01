// Writes the film of `./b drive film` with ffmpeg, which every distribution has and only this needs.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

// The numbers of `film.blood`.
enum { FINE, NO_ENCODER, NO_FILE, ENCODER_FAILED };
extern char **environ;

typedef struct {
    pid_t encoder;
    int to; // A socket, because a pipe that nobody reads would end the app.
    uint32_t w, h, *shown;
    uint64_t next; // The first frame that the film doesn't have yet.
    enum { EMPTY, SHOWS } state; // What `shown` holds.
} Film;
static Film *film;

static uint64_t finish(void) {
    int status = -1;
    close(film->to);
    while (waitpid(film->encoder, &status, 0) < 0 && errno == EINTR) {}
    free(film->shown);
    free(film);
    film = NULL;
    return WIFEXITED(status) && WEXITSTATUS(status) == 0 ? FINE : ENCODER_FAILED;
}

// Shows what there is until frame number `end`.
static bool show_until(uint64_t end) {
    const size_t size = (size_t)film->w * film->h * 4u;
    for (; film->next < end; film->next++) {
        for (size_t sent = 0; film->state == SHOWS && sent < size;) {
            const ssize_t n = send(film->to, (const char *)film->shown + sent, size - sent, MSG_NOSIGNAL);
            if (n < 0 && errno != EINTR) return false;
            if (n > 0) sent += (size_t)n;
        }
    }
    return true;
}

uint64_t dev_tools_film_open(const uint8_t *path, uint64_t len, uint64_t w, uint64_t h, uint64_t rate) {
    char name[4096], size[32], speed[16];
    if (film || !w || !h || w > 8192u || h > 8192u || (w | h) & 1u || !rate) return NO_ENCODER;
    if (!path || !len || len >= sizeof name - 5u || memchr(path, 0, len)) return NO_FILE;
    const int start = snprintf(name, sizeof name, "file:%.*s", (int)len, (const char *)path) - (int)len;
    const int file = open(name + start, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    if (file < 0) return NO_FILE;
    close(file);
    snprintf(size, sizeof size, "%ux%u", (unsigned)w, (unsigned)h);
    snprintf(speed, sizeof speed, "%u", (unsigned)rate);
    char *const args[] = {
        "ffmpeg", "-v", "error", "-nostdin", "-y", "-f", "rawvideo", "-pix_fmt", "bgr0", "-s", size, "-r", speed, "-i", "pipe:0",
        "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "iec61966-2-1",
        "-b:v", "12M", "-movflags", "+faststart", "-f", "mp4", name, NULL,
    };
    int ends[2];
    Film *f = calloc(1, sizeof *f);
    uint32_t *shown = malloc(w * h * 4u);
    if (!f || !shown || socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, ends) != 0) {
        free(f);
        free(shown);
        return ENCODER_FAILED;
    }
    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
    posix_spawn_file_actions_adddup2(&actions, ends[1], STDIN_FILENO);
    *f = (Film){ .to = ends[0], .w = (uint32_t)w, .h = (uint32_t)h, .shown = shown };
    const int failed = posix_spawnp(&f->encoder, args[0], &actions, NULL, args, environ);
    posix_spawn_file_actions_destroy(&actions);
    close(ends[1]);
    if (failed) {
        close(ends[0]);
        free(shown);
        free(f);
        (void)unlink(name + start);
        return NO_ENCODER;
    }
    film = f;
    return FINE;
}

uint64_t dev_tools_film_add(const uint32_t *pixels, uint64_t len, uint64_t w, uint64_t frame) {
    if (!film || !pixels || w < film->w || len < w * film->h) return ENCODER_FAILED;
    if (!show_until(frame)) return ENCODER_FAILED;
    for (uint32_t y = 0; y < film->h; y++) memcpy(film->shown + (size_t)y * film->w, pixels + y * w, film->w * 4u);
    film->state = SHOWS;
    return FINE;
}

uint64_t dev_tools_film_close(uint64_t end) {
    if (!film) return ENCODER_FAILED;
    const bool shown = show_until(end);
    const uint64_t closed = finish();
    return shown ? closed : ENCODER_FAILED;
}

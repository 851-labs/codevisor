#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <pthread.h>

typedef void *Ptr;
typedef struct {
    uintptr_t type;
    int refs, lock;
    unsigned flags;
    Ptr copy, dispose, release;
    unsigned private_data;
    Ptr private_pointer;
} GstMiniObjectLayout;
typedef struct {
    GstMiniObjectLayout object;
    Ptr pool;
    uint64_t pts, dts, duration;
} GstBufferTiming;

typedef enum { Showing, FindStart, FindPrevious } Step;

typedef struct {
    Ptr pipeline, sink, bus;
    int state;
    int64_t length, frame_ns, shown_ns, next_ns;
    Step step;
    int64_t deadline;
} Player;

enum { Null = 1, Paused = 3, Playing = 4, Time = 3, Error = 2 };
static struct {
    int (*init)(int *, char ***, Ptr);
    Ptr (*make)(const char *, const char *);
    void (*set)(Ptr, const char *, ...);
    Ptr (*caps)(const char *);
    void (*release)(Ptr);
    char *(*uri)(const char *, Ptr);
    void (*free)(Ptr);
    void (*unref)(Ptr);
    Ptr (*bus)(Ptr);
    Ptr (*pop)(Ptr, uint32_t);
    int (*change)(Ptr, int);
    int (*state)(Ptr, int *, int *, uint64_t);
    int (*seek)(Ptr, double, int, int, int, int64_t, int, int64_t);
    Ptr (*segment)(Ptr);
    uint64_t (*stream_time)(Ptr, int, uint64_t);
    int64_t (*now)(void);
    int (*position)(Ptr, int, int64_t *);
    int (*duration)(Ptr, int, int64_t *);
    Ptr (*pull)(Ptr, uint64_t);
    Ptr (*preroll)(Ptr, uint64_t);
    Ptr (*format)(Ptr);
    Ptr (*buffer)(Ptr);
    Ptr (*structure)(Ptr, unsigned);
    int (*fraction)(Ptr, const char *, int *, int *);
    int (*number)(Ptr, const char *, int *);
    size_t (*extract)(Ptr, size_t, Ptr, size_t);
} gst;
static pthread_once_t once = PTHREAD_ONCE_INIT;
static int available;
static void load(void) {
    Ptr lib = dlopen("libgstapp-1.0.so.0", RTLD_NOW | RTLD_LOCAL);
    if (!lib) return;
#define GET(key, sym) if (!(gst.key = (typeof(gst.key))dlsym(lib, #sym))) return
    GET(init, gst_init_check);
    GET(make, gst_element_factory_make);
    GET(set, g_object_set);
    GET(caps, gst_caps_from_string);
    GET(release, gst_mini_object_unref);
    GET(uri, gst_filename_to_uri);
    GET(free, g_free);
    GET(unref, gst_object_unref);
    GET(bus, gst_element_get_bus);
    GET(pop, gst_bus_pop_filtered);
    GET(change, gst_element_set_state);
    GET(state, gst_element_get_state);
    GET(seek, gst_element_seek);
    GET(segment, gst_sample_get_segment);
    GET(stream_time, gst_segment_to_stream_time);
    GET(now, g_get_monotonic_time);
    GET(position, gst_element_query_position);
    GET(duration, gst_element_query_duration);
    GET(pull, gst_app_sink_try_pull_sample);
    GET(preroll, gst_app_sink_try_pull_preroll);
    GET(format, gst_sample_get_caps);
    GET(buffer, gst_sample_get_buffer);
    GET(structure, gst_caps_get_structure);
    GET(fraction, gst_structure_get_fraction);
    GET(number, gst_structure_get_int);
    GET(extract, gst_buffer_extract);
#undef GET
    available = gst.init(NULL, NULL, NULL);
}
void cv_movie_close(uint64_t handle) {
    Player *p = (Player *)(uintptr_t)handle;
    if (!p) return;
    if (p->pipeline) {
        gst.change(p->pipeline, Null);
        gst.unref(p->pipeline);
    }
    if (p->bus) gst.unref(p->bus);
    free(p);
}
uint64_t cv_movie_open(const uint8_t *bytes, uint64_t len) {
    if (!len || memchr(bytes, 0, len)) return 0;
    pthread_once(&once, load);
    if (!available) return 0;
    char *path = strndup((const char *)bytes, len);
    int streaming = path && !strncmp(path, "http://127.0.0.1:", 17);
    char *uri = path && !streaming ? gst.uri(path, NULL) : NULL;
    if (!streaming && !uri) { free(path); return 0; }
    Player *p = calloc(1, sizeof *p);
    if (p) p->pipeline = gst.make("playbin", NULL);
    if (p && p->pipeline) {
        if (streaming) gst.set(p->pipeline, "buffer-size", 262144, "buffer-duration", (int64_t)2000000000, NULL);
        gst.set(p->pipeline, "uri", streaming ? path : uri, NULL);
    }
    free(path);
    if (uri) gst.free(uri);
    if (!p || !p->pipeline) { free(p); return 0; }
    p->sink = gst.make("appsink", NULL);
    Ptr caps = gst.caps("video/x-raw,format=BGRA");
    if (!p->sink || !caps) {
        if (p->sink) gst.unref(p->sink);
        if (caps) gst.release(caps);
        cv_movie_close((uintptr_t)p);
        return 0;
    }
    gst.set(p->sink, "caps", caps, "max-buffers", 1u, "drop", 1, "sync", 1, NULL);
    gst.set(p->pipeline, "video-sink", p->sink, NULL);
    gst.release(caps);
    p->bus = gst.bus(p->pipeline);
    p->state = Paused;
    gst.change(p->pipeline, Paused);
    return (uintptr_t)p;
}
static int seek_forward(Player *p, int64_t at) {
    p->step = Showing;
    if (at < 0) at = 0;
    if (p->length > 0 && at >= p->length) at = p->length - 1;
    if (!gst.seek(p->pipeline, 1.0, Time, 3, 1, at, 1, -1)) return 0;
    p->shown_ns = at;
    p->next_ns = 0;
    return 1;
}
void cv_movie_play(uint64_t h, bool play) {
    Player *p = (Player *)(uintptr_t)h;
    if (play && p->step != Showing) seek_forward(p, p->shown_ns);
    p->state = play ? Playing : Paused;
    gst.change(p->pipeline, p->state);
}
void cv_movie_mute(uint64_t h, bool mute) {
    gst.set(((Player *)(uintptr_t)h)->pipeline, "mute", (int)mute, NULL);
}
void cv_movie_seek(uint64_t h, double seconds) {
    Player *p = (Player *)(uintptr_t)h;
    seek_forward(p, (int64_t)(seconds * 1e9));
}
static int64_t sample_time(Ptr sample, int64_t *duration) {
    Ptr buffer = gst.buffer(sample), segment = gst.segment(sample);
    if (!buffer || !segment) return -1;
    GstBufferTiming timing;
    memcpy(&timing, buffer, sizeof timing);
    if (timing.pts == UINT64_MAX) return -1;
    uint64_t start = gst.stream_time(segment, Time, timing.pts);
    if (start > INT64_MAX) return -1;
    *duration = timing.duration <= INT64_MAX - start ? (int64_t)timing.duration : 0;
    return (int64_t)start;
}
static int reverse_to(Player *p, int64_t stop, Step step) {
    if (stop <= 1000) return seek_forward(p, 0);
    if (!gst.seek(p->pipeline, -1.0, Time, 3, 1, 0, 1, stop - 1000)) return 0;
    p->step = step;
    p->deadline = gst.now() + 5000000;
    return 1;
}
static int previous_by_rate(Player *p) {
    if (!p->frame_ns) return seek_forward(p, p->shown_ns);
    int64_t index = p->shown_ns / p->frame_ns;
    return seek_forward(p, (index - 1) * p->frame_ns + p->frame_ns / 2);
}
bool cv_movie_step(uint64_t h, bool forward) {
    Player *p = (Player *)(uintptr_t)h;
    if (!forward) {
        if (p->next_ns && reverse_to(p, p->next_ns, FindStart)) return true;
        return previous_by_rate(p);
    }
    if (p->next_ns > 0) {
        if (p->length > 0 && p->next_ns >= p->length - 1000) return seek_forward(p, p->shown_ns);
        return seek_forward(p, p->next_ns + 1000);
    }
    if (!p->frame_ns) return false;
    int64_t index = p->shown_ns / p->frame_ns;
    return seek_forward(p, (index + 1) * p->frame_ns + p->frame_ns / 2);
}
static uint64_t find_previous(Player *p) {
    Ptr sample = gst.preroll(p->sink, 0);
    if (!sample) {
        if (gst.now() < p->deadline) return 5;
        return previous_by_rate(p) ? 0 : 2;
    }
    int64_t duration = 0;
    int64_t start = sample_time(sample, &duration);
    gst.release(sample);
    if (start < 0) return previous_by_rate(p) ? 0 : 2;
    if (p->step == FindStart) {
        if (!reverse_to(p, start, FindPrevious)) return previous_by_rate(p) ? 0 : 2;
        return p->step == Showing ? 0 : 5;
    }
    return seek_forward(p, start > 0 ? start + 1000 : 0) ? 0 : 2;
}
uint64_t cv_movie_status(uint64_t h, double *out, uint64_t count) {
    Player *p = (Player *)(uintptr_t)h;
    if (count < 4) return 2;
    Ptr message = gst.pop(p->bus, Error);
    if (message) { gst.release(message); return 2; }
    if (p->step != Showing) return find_previous(p);
    int state = 0;
    if (!gst.state(p->pipeline, &state, NULL, 0)) return 2;
    if (state < Paused) return 0;
    int64_t pos = 0;
    if (p->length <= 0) gst.duration(p->pipeline, Time, &p->length);
    if (gst.position(p->pipeline, Time, &pos) && pos > 0) out[0] = pos / 1e9;
    if (p->length > 0) out[1] = p->length / 1e9;
    return 1;
}
uint64_t cv_movie_take_frame(uint64_t h) {
    Player *p = (Player *)(uintptr_t)h;
    if (p->step != Showing) return 0;
    Ptr sample = p->state == Playing ? gst.pull(p->sink, 0) : gst.preroll(p->sink, 0);
    if (sample) {
        int64_t duration = 0;
        int64_t at = sample_time(sample, &duration);
        p->next_ns = 0;
        if (at >= 0) {
            p->shown_ns = at;
            if (duration > 0) p->next_ns = at + duration;
        } else if (p->state == Playing && gst.position(p->pipeline, Time, &at)) {
            p->shown_ns = at;
        }
        Ptr caps = gst.format(sample);
        Ptr info = caps ? gst.structure(caps, 0) : NULL;
        int n, d;
        if (info && gst.fraction(info, "framerate", &n, &d) && n > 0 && d > 0)
            p->frame_ns = (1000000000LL * d + n / 2) / n;
    }
    return (uintptr_t)sample;
}
uint64_t cv_movie_size(uint64_t f) {
    Ptr caps = gst.format((Ptr)(uintptr_t)f);
    Ptr info = caps ? gst.structure(caps, 0) : NULL;
    int w = 0, h = 0;
    if (!info || !gst.number(info, "width", &w) || !gst.number(info, "height", &h)) return 0;
    return ((uint64_t)w << 32) | (uint32_t)h;
}
uint64_t cv_movie_pixels(uint64_t f, uint8_t *out, uint64_t n) {
    Ptr buf = gst.buffer((Ptr)(uintptr_t)f);
    return buf && gst.extract(buf, 0, out, n) == n;
}
void cv_movie_release_frame(uint64_t f) { gst.release((Ptr)(uintptr_t)f); }

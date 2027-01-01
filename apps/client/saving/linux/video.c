#define _GNU_SOURCE
#include "fitted.h"
#include <dlfcn.h>
#include <pthread.h>
#include <string.h>

typedef void *Ptr;
enum { Null = 1, Paused = 3, ErrorOrEnd = 3, VideoOnly = 1, Upright = 8, Tries = 200 };
static const uint64_t tenth = 100000000;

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
    Ptr (*preroll)(Ptr, uint64_t);
    Ptr (*format)(Ptr);
    Ptr (*buffer)(Ptr);
    Ptr (*structure)(Ptr, unsigned);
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
    GET(preroll, gst_app_sink_try_pull_preroll);
    GET(format, gst_sample_get_caps);
    GET(buffer, gst_sample_get_buffer);
    GET(structure, gst_caps_get_structure);
    GET(number, gst_structure_get_int);
    GET(extract, gst_buffer_extract);
#undef GET
    available = gst.init(NULL, NULL, NULL);
}

static uint64_t picture_of(Ptr sample, uint32_t side) {
    Ptr caps = gst.format(sample), buffer = gst.buffer(sample);
    Ptr shape = caps ? gst.structure(caps, 0) : NULL;
    int w = 0, h = 0;
    if (!shape || !buffer || !gst.number(shape, "width", &w) || !gst.number(shape, "height", &h)) return 0;
    if (w < 1 || h < 1 || w > 16384 || h > 16384) return 0;
    size_t size = (size_t)w * h * 4;
    uint8_t *pixels = malloc(size);
    uint64_t handle = 0;
    if (pixels && gst.extract(buffer, 0, pixels, size) == size) {
        Frame frame = {.top = pixels, .pitch = (int64_t)w * 4, .w = (uint32_t)w, .h = (uint32_t)h};
        handle = fitted(&frame, side);
    }
    free(pixels);
    return handle;
}

static uint64_t first_picture(Ptr pipeline, Ptr sink, uint32_t side) {
    Ptr bus = gst.bus(pipeline), sample = NULL, wrong = NULL;
    gst.change(pipeline, Paused);
    for (int i = 0; i < Tries && !sample && !wrong; ++i) {
        sample = gst.preroll(sink, tenth);
        if (!sample && bus) wrong = gst.pop(bus, ErrorOrEnd);
    }
    uint64_t handle = sample ? picture_of(sample, side) : 0;
    if (sample) gst.release(sample);
    if (wrong) gst.release(wrong);
    gst.change(pipeline, Null);
    if (bus) gst.unref(bus);
    return handle;
}

uint64_t cv_markup_open_video(const uint8_t *bytes, uint64_t count, uint64_t side) {
    if (!count || !side || side > 8192 || memchr(bytes, 0, count)) return 0;
    pthread_once(&once, load);
    if (!available) return 0;
    char *path = strndup((const char *)bytes, count);
    char *uri = path ? gst.uri(path, NULL) : NULL;
    free(path);
    if (!uri) return 0;
    Ptr pipeline = gst.make("playbin", NULL), sink = gst.make("appsink", NULL), flip = gst.make("videoflip", NULL);
    Ptr caps = gst.caps("video/x-raw,format=BGRx,pixel-aspect-ratio=1/1");
    uint64_t handle = 0;
    if (pipeline && sink && caps) {
        gst.set(sink, "caps", caps, "max-buffers", 1u, NULL);
        gst.set(pipeline, "uri", uri, "flags", VideoOnly, "video-sink", sink, NULL);
        if (flip) {
            gst.set(flip, "video-direction", Upright, NULL);
            gst.set(pipeline, "video-filter", flip, NULL);
        }
        handle = first_picture(pipeline, sink, (uint32_t)side);
    } else {
        if (sink) gst.unref(sink);
        if (flip) gst.unref(flip);
    }
    if (caps) gst.release(caps);
    gst.free(uri);
    if (pipeline) gst.unref(pipeline);
    return handle;
}

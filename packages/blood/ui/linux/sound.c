// Short notification sounds. Decode and play away from the event loop. Load the desktop audio stack only on demand.
#include "wire.h"
#include <dlfcn.h>
#include <math.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

// The stable C interfaces of libsndfile and libpulse-simple, both optional.
typedef struct { int64_t frames; int rate, channels, format, sections, seekable; } SoundInfo;
typedef struct { int format; uint32_t rate; uint8_t channels; } SampleSpec;
enum { READ_SOUND = 0x10, PLAYBACK = 1, FLOAT_LE = 5, RATE = 48000 };
static float *decode(const char *path, SoundInfo *info) {
    void *lib = dlopen("libsndfile.so.1", RTLD_LOCAL | RTLD_NOW);
    if (!lib) return NULL;
    void *(*open_file)(const char *, int, SoundInfo *) = dlsym(lib, "sf_open");
    int64_t (*read_frames)(void *, float *, int64_t) = dlsym(lib, "sf_readf_float");
    int (*close_file)(void *) = dlsym(lib, "sf_close");
    void *file = open_file && read_frames && close_file ? open_file(path, READ_SOUND, info) : NULL;
    float *out = NULL;
    if (file) {
        if (info->channels >= 1 && info->channels <= 2 && info->rate > 0 && info->rate <= 192000 &&
            info->frames > 0 && info->frames <= 5 * info->rate) {
            out = malloc(sizeof(float) * info->frames * info->channels);
            if (out && read_frames(file, out, info->frames) != info->frames) { free(out); out = NULL; }
        }
        close_file(file);
    }
    dlclose(lib);
    return out;
}
// A short struck glass tone for systems without the macOS sound file.
static float *glass(SoundInfo *info) {
    *info = (SoundInfo){ .frames = RATE * 3 / 4, .channels = 1, .rate = RATE };
    float *out = malloc(sizeof(float) * info->frames);
    if (!out) return NULL;
    for (int i = 0; i < info->frames; ++i) {
        const double t = (double)i / RATE, phase = 6.28318530718 * 1230 * t;
        out[i] = (float)((1 - exp(-1200*t)) * (0.25*sin(phase)*exp(-9*t) + 0.08*sin(2.71*phase)*exp(-16*t)));
    }
    return out;
}
static void play(float *samples, const SoundInfo *info) {
    void *lib = dlopen("libpulse-simple.so.0", RTLD_LOCAL | RTLD_NOW);
    if (!lib) return;
    void *(*start)(const char *, const char *, int, const char *, const char *, const SampleSpec *,
                   const void *, const void *, int *) = dlsym(lib, "pa_simple_new");
    int (*write_audio)(void *, const void *, size_t, int *) = dlsym(lib, "pa_simple_write");
    int (*drain)(void *, int *) = dlsym(lib, "pa_simple_drain");
    void (*finish)(void *) = dlsym(lib, "pa_simple_free");
    if (start && write_audio && drain && finish) {
        const SampleSpec spec = { FLOAT_LE, (uint32_t)info->rate, (uint8_t)info->channels };
        void *stream = start(NULL, "Codevisor", PLAYBACK, NULL, "Notification", &spec, NULL, NULL, NULL);
        if (stream) {
            if (!write_audio(stream, samples, sizeof(float) * info->frames * info->channels, NULL)) (void)drain(stream, NULL);
            finish(stream);
        }
    }
    dlclose(lib);
}
// Refuse a fifth simultaneous sound instead of building a backlog of old alerts.
static atomic_uint playing;
static void *sound_thread(void *path) {
    SoundInfo info = {0};
    float *samples = !strcmp(path, "/System/Library/Sounds/Glass.aiff") ? glass(&info) : decode(path, &info);
    if (samples) play(samples, &info);
    free(samples);
    free(path);
    atomic_fetch_sub(&playing, 1);
    return NULL;
}
bool sound_play(Words path) {
    if (atomic_fetch_add(&playing, 1) < 4) {
        char *copy = words_copy(path);
        pthread_t thread;
        if (copy && !pthread_create(&thread, NULL, sound_thread, copy)) {
            pthread_detach(thread);
            return true;
        }
        free(copy);
    }
    atomic_fetch_sub(&playing, 1);
    return false;
}

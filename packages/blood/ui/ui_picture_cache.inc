// The host supplies picture_cover. Only the render thread uploads decoded pixels.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { PICTURE_SIDE = 4096, PICTURE_NAME = 2048, PICTURES_MOST = 1024 };
#define PICTURE_BYTES (96uLL << 20)
static const char tag[] = "picture ";

typedef struct Picture {
    struct Picture *next;
    const char *name;
    uint32_t id, w, h, until, same;
    uint64_t frame; // The last one that asked for it.
    enum { PICTURE_WANTED, PICTURE_DECODING, PICTURE_DECODED, PICTURE_ON_GPU, PICTURE_MISSING } state;
    uint8_t *pixels; // Only while it is decoded.
} Picture;

struct UiPictures {
    UiRenderer *renderer;
    void (*arrived)(void *window);
    void *window;
#ifdef _WIN32
    SRWLOCK mu;
    CONDITION_VARIABLE more;
    HANDLE thread;
#else
    pthread_mutex_t mu;
    pthread_cond_t more;
    pthread_t thread;
#endif
    enum { WORKER_NONE, WORKER_RUNS, WORKER_ENDS } worker;
    uint64_t frame;
    uint32_t count;
    Picture *all;
};

#ifdef _WIN32
static void lock_cache(UiPictures *all) { AcquireSRWLockExclusive(&all->mu); }
static void unlock_cache(UiPictures *all) { ReleaseSRWLockExclusive(&all->mu); }
static void wait_for_work(UiPictures *all) { SleepConditionVariableSRW(&all->more, &all->mu, INFINITE, 0); }
static void wake_worker(UiPictures *all) { WakeConditionVariable(&all->more); }
static DWORD WINAPI work(void *context) {
#else
static void lock_cache(UiPictures *all) { pthread_mutex_lock(&all->mu); }
static void unlock_cache(UiPictures *all) { pthread_mutex_unlock(&all->mu); }
static void wait_for_work(UiPictures *all) { pthread_cond_wait(&all->more, &all->mu); }
static void wake_worker(UiPictures *all) { pthread_cond_signal(&all->more); }
static void *work(void *context) {
#endif
    UiPictures *all = context;
    lock_cache(all);
    while (all->worker == WORKER_RUNS) {
        Picture *p = all->all;
        while (p && p->state != PICTURE_WANTED) p = p->next;
        if (!p) {
            wait_for_work(all);
            continue;
        }
        p->state = PICTURE_DECODING; // Nobody frees it now.
        unlock_cache(all);
        uint8_t *pixels = picture_cover(p->name, p->w, p->h);
        lock_cache(all);
        p->pixels = pixels;
        p->state = pixels ? PICTURE_DECODED : PICTURE_MISSING;
        if (pixels && all->worker == WORKER_RUNS) all->arrived(all->window);
    }
    unlock_cache(all);
    return 0;
}

static Picture *find(const UiPictures *all, uint32_t id) {
    Picture *p = all->all;
    while (p && p->id != id) p = p->next;
    return p;
}
static void free_picture(Picture *p) {
    free(p->pixels);
    free(p);
}

// Lets go of what no frame has shown lately, once all of them take too much.
static void trim(UiPictures *all) {
    uint64_t bytes = 0;
    for (const Picture *p = all->all; p; p = p->next) bytes += p->state == PICTURE_ON_GPU || p->pixels ? (uint64_t)p->w * p->h * 4u : 0u;
    while (bytes > PICTURE_BYTES || all->count >= PICTURES_MOST) {
        Picture **oldest = NULL;
        for (Picture **at = &all->all; *at; at = &(*at)->next) {
            if ((*at)->frame + 1u >= all->frame || (*at)->state == PICTURE_DECODING) continue;
            if (!oldest || (*at)->frame < (*oldest)->frame) oldest = at;
        }
        if (!oldest) return;
        Picture *p = *oldest;
        *oldest = p->next;
        all->count--;
        if (p->state == PICTURE_ON_GPU || p->pixels) bytes -= (uint64_t)p->w * p->h * 4u;
        if (p->state == PICTURE_ON_GPU) ui_renderer_release(all->renderer, (UiTextureKey){ UI_IMAGE, p->id | UI_IMAGE_PICTURE });
        free_picture(p);
    }
}

static void want(UiPictures *all, const uint8_t *bytes, uint32_t len, UiPicturesCome come) {
    char text[PICTURE_NAME];
    if (len >= sizeof text) return;
    memcpy(text, bytes, len);
    text[len] = 0;
    uint32_t id, w, h, hold, until, same;
    float n[4];
    int at = 0;
#ifdef _WIN32
    const int fields = sscanf_s(
#else
    const int fields = sscanf(
#endif
        text + sizeof tag - 1u, "%u %u %u %u %f %f %f %f %u %u %n",
        &id, &w, &h, &hold, &n[0], &n[1], &n[2], &n[3], &until, &same, &at);
    if (fields != 10 || at == 0) return;
    const char *name = text + sizeof tag - 1u + at;
    if (w == 0u || h == 0u || w > PICTURE_SIDE || h > PICTURE_SIDE || !*name) return;
    Picture *p = find(all, id);
    if (!p) {
        trim(all);
        if (all->count >= PICTURES_MOST || !(p = calloc(1u, sizeof *p + strlen(name) + 1u))) return;
        char *copy = (char *)(p + 1);
        memcpy(copy, name, strlen(name) + 1u);
        *p = (Picture){ .next = all->all, .id = id, .w = w, .h = h, .until = until, .same = same, .name = copy };
        all->all = p;
        all->count++;
        if (come == UI_PICTURES_AT_ONCE) {
            p->pixels = picture_cover(name, w, h);
            p->state = p->pixels ? PICTURE_DECODED : PICTURE_MISSING;
        } else {
            if (all->worker == WORKER_NONE) {
#ifdef _WIN32
                all->thread = CreateThread(NULL, 0, work, all, 0, NULL);
                if (all->thread) all->worker = WORKER_RUNS;
#else
                if (pthread_create(&all->thread, NULL, work, all) == 0) all->worker = WORKER_RUNS;
#endif
            }
            wake_worker(all);
        }
    }
    if (p->w != w || p->h != h) return;
    p->frame = all->frame;
    if (p->state != PICTURE_DECODED) return;
    bool sent = ui_renderer_upload(all->renderer, (UiTextureKey){ UI_IMAGE, id | UI_IMAGE_PICTURE }, p->pixels, w, h, w * 4u, PixelOrder_Rgba8);
    p->state = sent ? PICTURE_ON_GPU : PICTURE_MISSING;
    free(p->pixels);
    p->pixels = NULL;
}

void ui_pictures_collect(UiPictures *all, const UiScene *scene, UiPicturesCome come) {
    if (!scene->icons || !scene->text) return;
    lock_cache(all);
    all->frame++;
    for (uint32_t i = 0; i < scene->icon_count; i++) {
        const IconRun *run = &scene->icons[i];
        if ((run->kind & UI_ICON_KIND_MASK) != UI_ICON_PREWARM || (uint64_t)run->byte_off + run->byte_len > scene->text_len) continue;
        const uint8_t *text = scene->text + run->byte_off;
        if (run->byte_len >= sizeof tag && memcmp(text, tag, sizeof tag - 1u) == 0) want(all, text, run->byte_len, come);
    }
    unlock_cache(all);
}

// What shows in the place of a picture that isn't there yet: the one its view named, or the one of the same thing before.
uint32_t ui_pictures_shown(UiPictures *all, uint32_t image) {
    if ((image & UI_IMAGE_EXTERNAL) || !(image & UI_IMAGE_PICTURE)) return image;
    lock_cache(all);
    const Picture *p = find(all, image & ~UI_IMAGE_PICTURE), *best = NULL;
    if (p && p->state != PICTURE_ON_GPU) {
        const Picture *until = p->until ? find(all, p->until) : NULL;
        if (until && until->state == PICTURE_ON_GPU) best = until;
        for (const Picture *q = p->same ? all->all : NULL; q; q = q->next) {
            if (q->same == p->same && q->state == PICTURE_ON_GPU && (!best || best == until || q->frame > best->frame)) best = q;
        }
    }
    const uint32_t shown = best ? best->id | UI_IMAGE_PICTURE : image;
    unlock_cache(all);
    return shown;
}

UiPictures *ui_pictures_create(UiRenderer *renderer, void (*arrived)(void *window), void *window) {
    UiPictures *all = calloc(1, sizeof *all);
    if (!all) return NULL;
    *all = (UiPictures){ .renderer = renderer, .arrived = arrived, .window = window };
#ifdef _WIN32
    InitializeSRWLock(&all->mu);
    InitializeConditionVariable(&all->more);
#else
    pthread_mutex_init(&all->mu, NULL);
    pthread_cond_init(&all->more, NULL);
#endif
    return all;
}

void ui_pictures_destroy(UiPictures *all) {
    if (!all) return;
    lock_cache(all);
    const bool runs = all->worker == WORKER_RUNS;
    all->worker = WORKER_ENDS;
    wake_worker(all);
    unlock_cache(all);
#ifdef _WIN32
    if (runs) {
        WaitForSingleObject(all->thread, INFINITE);
        CloseHandle(all->thread);
    }
#else
    if (runs) (void)pthread_join(all->thread, NULL);
    pthread_cond_destroy(&all->more);
    pthread_mutex_destroy(&all->mu);
#endif
    while (all->all) {
        Picture *p = all->all;
        all->all = p->next;
        free_picture(p);
    }
    free(all);
}

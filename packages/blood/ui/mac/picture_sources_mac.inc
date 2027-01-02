// Pictures that somebody else makes in its own time (`UI_PICTURE_SOURCE`). Included by pictures_mac.inc.

/// How long a frame waits for a picture, where it must be there.
#define PICTURE_WAIT_NS (10uLL * NSEC_PER_SEC)

@interface UiJob : NSObject {
@public
    UiMetal *m;  // only while the pictures aren't closed
    UiPictures *all;
    UiPicture *picture;
    id<MTLDevice> device;
    float scale;
    dispatch_semaphore_t done;
}
@end
@implementation UiJob
@end

static int picture_source_of(const char *name) {
    size_t sources = 0;
    const UiSourceOffer *all = ui_offers("ui_sources", sizeof *all, &sources);
    for (size_t i = 0; i < sources; i++) {
        if (strncmp(name, all[i].prefix, strlen(all[i].prefix)) == 0) return (int)i;
    }
    return -1;
}

/// Under the lock of the pictures. A window on another screen asks again, and shows what it has until then.
static void picture_ask(UiMetal *m, UiPicture *p, NSString *name) {
    p->asked = true;
    p->scale = m->scale;
    UiJob *job = [UiJob new];
    job->m = m;
    job->all = m->pictures;
    job->picture = p;
    job->device = m->device;
    job->scale = m->scale;
    job->done = pictures_must_be_there(m) ? dispatch_semaphore_create(0) : nil;
    if (job->done) [m->pictures->waited addObject:job];
    // View.picture counts two pixels to a point.
    uint32_t w = MAX(1u, (uint32_t)lroundf(p->width * m->scale / 2.0f)), h = MAX(1u, (uint32_t)lroundf(p->height * m->scale / 2.0f));
    size_t sources = 0;
    const UiSourceOffer *all = ui_offers("ui_sources", sizeof *all, &sources);
    all[p->source].ask(CFBridgingRetain(job), name.UTF8String, w, h, m->scale);
}

/// Waits for what this frame asked for, if anything has to be there. Without the lock, which the answers need.
static void pictures_wait(UiPictures *all) {
    NSArray<UiJob *> *jobs = [all->waited copy];
    [all->waited removeAllObjects];
    for (UiJob *job in jobs) dispatch_semaphore_wait(job->done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)PICTURE_WAIT_NS));
}

bool ui_picture_wanted(UiPictureJob job) {
    UiJob *j = (__bridge UiJob *)job;
    @synchronized(j->all) { return !j->all->closed && j->picture->scale == j->scale && j->picture->frame + 1 >= j->all->frame; }
}

/// The same bytes are another picture in another color space.
static uint64_t picture_hash(CGContextRef c) {
    const uint64_t *at = CGBitmapContextGetData(c);
    size_t n = CGBitmapContextGetBytesPerRow(c) * CGBitmapContextGetHeight(c) / 8u;
    uint64_t hash = 0x9E3779B97F4A7C15uLL ^ (CGBitmapContextGetWidth(c) << 32 | CGBitmapContextGetHeight(c)) ^ (uint64_t)picture_is_p3(c) << 63;
    for (size_t i = 0; i < n; i++) {
        hash = (hash ^ at[i]) * 0xFF51AFD7ED558CCDuLL;
        hash ^= hash >> 32;
    }
    return hash;
}

void ui_picture_give(UiPictureJob job, CGContextRef bitmap) {
    UiJob *j = (__bridge UiJob *)job;
    NSNumber *hash = @(picture_hash(bitmap));
    UiPixels *pixels = nil;
    @synchronized(j->all) {
        if (j->all->closed) return;
        pixels = [j->all->shared objectForKey:hash];
    }
    if (!pixels) {
        id<MTLTexture> texture = picture_upload(j->device, bitmap);
        if (!texture) return;
        pixels = picture_pixels(j->all, texture, picture_is_p3(bitmap));
    }
    @synchronized(j->all) {
        if (j->all->closed || j->picture->scale != j->scale) return;
        [j->all->shared setObject:pixels forKey:hash];
        j->picture->pixels = pixels;
        picture_offer(j->picture);
    }
    if (j->done) return;
    picture_tell(j->m, j->all, 0);
}

void ui_picture_end(UiPictureJob job) {
    UiJob *j = CFBridgingRelease(job);
    bool changed = false;
    @synchronized(j->all) {
        UiPicture *p = j->picture;
        if (!j->all->closed && p->scale == j->scale) {
            UiPixels *was = picture_shown(j->all, p);
            p->done = true;
            picture_offer(p);
            changed = picture_shown(j->all, p) != was;
        }
    }
    if (j->done) dispatch_semaphore_signal(j->done);
    else if (changed) picture_tell(j->m, j->all, 0);
}

void ui_picture_lapse(UiPictureJob job) {
    UiJob *j = CFBridgingRelease(job);
    @synchronized(j->all) { if (j->picture->scale == j->scale) j->picture->asked = false; }
    if (j->done) dispatch_semaphore_signal(j->done);
}

// The blink of the caret. Included by metal_mac.m.
//
// The app draws a frame with a solid caret and nothing more until something happens. In between, a timer
// draws that same frame again with the caret at another strength: the words, quads and glass of it are
// still where the GPU read them, so it costs no layout, no shaping and no blur.

// Half a blink, and how long the caret is half lit on the way.
static const uint64_t CARET_HALF_NS = 530000000uLL, CARET_FADE_NS = 40000000uLL;

// How much of the caret shows `t` after it was drawn anew, and when that changes.
static float caret_at(uint64_t t, uint64_t *next) {
    uint64_t half = t / CARET_HALF_NS, in = t % CARET_HALF_NS;
    bool lit = half % 2u == 0u, fades = half > 0u && in < CARET_FADE_NS;
    *next = half * CARET_HALF_NS + (fades ? CARET_FADE_NS : CARET_HALF_NS);
    return fades ? 0.5f : lit ? 1.0f : 0.0f;
}

static void caret_stop(UiCaret *c) {
    if (c->timer) dispatch_source_cancel(c->timer);
    c->timer = nil;
}

// Draws the last frame again. The caller has a permit of `inflight`, which goes back in any case.
static bool replay_frame(UiMetal *m) {
    const UiLastFrame *f = &m->last_frame;
    @autoreleasepool {
        pthread_mutex_lock(&m->post_pass_mu);
        bool post_pass_on = m->post_pass_fn != NULL;
        pthread_mutex_unlock(&m->post_pass_mu);
        // The app in a pane may have begun to show wide color, or be done with it.
        m->last_frame.wide = frame_is_wide(m, f, post_pass_on);
        dispatch_semaphore_t sem = m->inflight;
        id<CAMetalDrawable> drawable = nil;
        id<MTLTexture> target = nil;
        uint32_t shared = 0u;
        if (m->share) {
            target = share_next(m, f->wide, &shared);
        } else {
            m->layer.presentsWithTransaction = NO;
            layer_widen(m->layer, f->wide);
            drawable = [m->layer nextDrawable];
            target = drawable.texture;
        }
        id<MTLCommandBuffer> cb = target ? [m->queue commandBuffer] : nil;
        if (!cb) {
            dispatch_semaphore_signal(sem);
            return false;
        }
        m->encode_ri = f->ri;
        m->encode_pending = true;
        bool ok = encode_frame_passes(m, cb, target, f, post_pass_on);
        m->encode_pending = false;
        if (!ok) {
            dispatch_semaphore_signal(sem);
            return false;
        }
        dispatch_group_t slot_done = m->slot_done[f->ri];
        UiMetalAsyncState *state = m->async_state;
        uint32_t flags = f->glass_n ? UI_ASYNC_FAIL_GLASS : 0u;
        dispatch_group_enter(slot_done);
        [cb addCompletedHandler:^(id<MTLCommandBuffer> done) {
            if (done.status != MTLCommandBufferStatusCompleted && state) {
                atomic_fetch_or_explicit(&state->fail_bits, flags, memory_order_release);
            }
            dispatch_group_leave(slot_done);
            dispatch_semaphore_signal(sem);
        }];
        if (m->share) share_present(m, cb, shared);
        else [cb presentDrawable:drawable];
        [cb commit];
    }
    return true;
}

// Draws the last frame again with this much of its caret. Leaves it be when the GPU or the display is behind.
static bool caret_draw(UiMetal *m, float lit) {
    const UiLastFrame *f = &m->last_frame;
    if (!f->valid || f->caret_ix == UINT32_MAX || m->headless || (!m->layer && !m->share) || !slot_is_gpu_idle(m, f->ri)) return false;
    if (dispatch_semaphore_wait(m->inflight, DISPATCH_TIME_NOW) != 0) return false;
    QuadInst *quads = m->slots[f->ri].quads.items;
    quads[f->caret_ix] = f->caret_quad;
    quads[f->caret_ix].fill = f->caret_quad.fill * (_Float16)lit;
    return replay_frame(m);
}

static void caret_tick(UiMetal *m);

static void caret_wait(UiMetal *m, uint64_t ns) {
    UiCaret *c = &m->caret;
    if (!c->timer) {
        c->timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
        if (!c->timer) return;
        dispatch_source_set_event_handler(c->timer, ^{ caret_tick(m); });
        dispatch_activate(c->timer);
    }
    dispatch_source_set_timer(c->timer, dispatch_time(DISPATCH_TIME_NOW, (int64_t)ns), DISPATCH_TIME_FOREVER, 5 * NSEC_PER_MSEC);
}

static bool caret_blinks(const UiCaret *c) {
    return c->beat != 0u && !c->held && !AXPrefersNonBlinkingTextInsertionIndicator();
}

static void caret_tick(UiMetal *m) {
    UiCaret *c = &m->caret;
    if (!caret_blinks(c)) {
        // It stays lit. A window that nobody can see draws that when it shows again.
        bool draws = c->shown != 1.0f && !c->unseen && m->last_frame.valid && m->last_frame.caret_ix != UINT32_MAX;
        if (draws && !caret_draw(m, 1.0f)) {
            caret_wait(m, CARET_FADE_NS);
            return;
        }
        if (draws) c->shown = 1.0f;
        caret_stop(c);
        return;
    }
    uint64_t t = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - c->since_ns, next = 0uLL;
    float lit = caret_at(t, &next);
    if (lit != c->shown && caret_draw(m, lit)) c->shown = lit;
    caret_wait(m, next - t);
}

// How much of the caret this frame shows. Another beat starts the blink anew, and 0 is no blink.
static float caret_frame(UiMetal *m, uint32_t beat) {
    UiCaret *c = &m->caret;
    uint64_t now = clock_gettime_nsec_np(CLOCK_UPTIME_RAW), next = 0uLL;
    if (beat != c->beat) c->since_ns = now;
    c->beat = beat;
    c->shown = 1.0f;
    if (!caret_blinks(c)) {
        caret_stop(c);
        return 1.0f;
    }
    c->shown = caret_at(now - c->since_ns, &next);
    caret_wait(m, next - (now - c->since_ns));
    return c->shown;
}

void ui_metal_hold_caret(UiMetal *m, bool held, bool unseen) {
    if (!m) return;
    m->caret.unseen = unseen;
    if (m->caret.held == held) return;
    m->caret.held = held;
    m->caret.since_ns = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    if (m->caret.beat) caret_tick(m);
}

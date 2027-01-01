// Large areas of one color. Included by renderer.c.
//
// quad_fs does everything a quad can be, at each of its pixels. A GPU doesn't notice, but a computer without one takes
// 25 ms to fill a window that way. So the inside of a large area, where nothing but its color comes out, goes to a shader
// that only returns that, and quad_fs draws what is left around it: corners, borders and a soft clip. The pixels are the same.

// Smaller ones cost less together in one draw than alone in two, and a GPU is busier with a draw than with pixels.
static float plain_least(const UiRenderer *r) { return r->gpu->info.kind == UI_GPU_SOFTWARE ? 400.0f : 9216.0f; } // pixels

typedef struct { float x0, y0, x1, y1; } Edges;

static Edges edges_meet(Edges a, Edges b) {
    return (Edges){ fmaxf(a.x0, b.x0), fmaxf(a.y0, b.y0), fminf(a.x1, b.x1), fminf(a.y1, b.y1) };
}
static Edges edges_in(Edges e, float by) { return (Edges){ e.x0 + by, e.y0 + by, e.x1 - by, e.y1 - by }; }
static Pixels pixels_between(Edges e) { return (Pixels){ (uint32_t)e.x0, (uint32_t)e.y0, (uint32_t)(e.x1 - e.x0), (uint32_t)(e.y1 - e.y0) }; }
static float most_of(const blood_f32x4 *v) { return fmaxf(fmaxf((*v)[0], (*v)[1]), fmaxf((*v)[2], (*v)[3])); }

// How far a corner bends into its box (SMOOTH_REACH in the shaders), and the pixel that is smoothed.
static float corner_room(float radius, float px) { return radius > 0.01f ? radius * 1.53f + 2.0f * px : 0.0f; }

// Where a clip lets everything through, and where it lets anything through.
typedef struct { Edges all, some; bool none; } Opening;

static Opening opening_of(const UiRenderer *r, const QuadInst *q, float px) {
    const Edges open = { -1e9f, -1e9f, 1e9f, 1e9f };
    const ClipRect *clip = NULL;
    const blood_f32x4 *rect = &q->clip;
    if (q->flags & UI_FLAG_CLIP_INDEX) {
        uint32_t slot = q->flags >> 16u;
        if (slot >= r->clips.capacity) return (Opening){ .none = true };
        clip = &((const ClipRect *)r->clips.items)[slot];
        rect = &clip->rect;
    }
    const blood_f32x4 *c = rect;
    if ((*c)[0] == 0.0f && (*c)[1] == 0.0f && (*c)[2] == 0.0f && (*c)[3] == 0.0f) return (Opening){ open, open, false };
    if (!((*c)[2] > 0.0f) || !((*c)[3] > 0.0f) || !((*c)[2] < 1e9f) || !((*c)[3] < 1e9f)) return (Opening){ .none = true };
    Edges some = { (*c)[0], (*c)[1], (*c)[0] + (*c)[2], (*c)[1] + (*c)[3] }, all = some;
    if (clip) {
        // A smooth corner has its own radius in `bend`, in 64ths.
        all = edges_in(all, corner_room(fmaxf(most_of(&clip->radii), most_of(&clip->bend) / 64.0f), px));
        if (clip->fade[1] > 0.0f) all.x0 = fmaxf(all.x0, clip->fade[0] + clip->fade[1]);
        if (clip->fade[3] > 0.0f) all.x1 = fminf(all.x1, clip->fade[2] - clip->fade[3]);
    }
    return (Opening){ all, some, false };
}

typedef struct {
    Pixels inside, whole; // Nothing of it is outside of `whole`.
    bool   covers;        // What is under it can't be seen.
} Plain;

static bool plain_of(const UiRenderer *r, const QuadInst *q, float least, Plain *out) {
    const float across = (float)r->target.w / r->width, down = (float)r->target.h / r->height;
    if (q->kind != 0u || (q->flags & QUAD_FROST) || !(q->rect[2] * q->rect[3] * across * down >= least)) return false;
    const float px = 1.0f / fmaxf(fminf(across, down), 0.01f), alpha = half_at(&q->fill, 3);
    const Opening clip = opening_of(r, q, px);
    if (clip.none || !(alpha > 0.001f)) return false;
    const float radius = fmaxf(fmaxf(half_at(&q->radii, 0), half_at(&q->radii, 1)), fmaxf(half_at(&q->radii, 2), half_at(&q->radii, 3)));
    const float border = half_at(&q->border, 0);
    const bool sharp = !(radius > 0.01f) && !(border > 0.01f), shadow = half_at(&q->shadow, 3) > 0.0f;
    const Edges all = { q->rect[0], q->rect[1], q->rect[0] + q->rect[2], q->rect[1] + q->rect[3] };
    Edges in = edges_meet(edges_in(all, corner_room(radius, px) + (border > 0.01f ? border + 2.0f * px : 0.0f)), clip.all);
    Edges most = edges_meet(shadow ? edges_in(all, -1e6f) : sharp ? all : edges_in(all, -2.0f * px), clip.some);
    // The middle of a pixel decides, so what rounding adds to an edge doesn't matter.
    const Edges target = { 0.0f, 0.0f, (float)r->target.w, (float)r->target.h };
    in = edges_meet((Edges){ ceilf(in.x0 * across - 0.01f), ceilf(in.y0 * down - 0.01f), floorf(in.x1 * across + 0.01f), floorf(in.y1 * down + 0.01f) }, target);
    most = edges_meet((Edges){ floorf(most.x0 * across + 0.01f), floorf(most.y0 * down + 0.01f), ceilf(most.x1 * across - 0.01f), ceilf(most.y1 * down - 0.01f) }, target);
    if (!(in.x1 > in.x0) || !(in.y1 > in.y0) || !((in.x1 - in.x0) * (in.y1 - in.y0) >= least)) return false;
    out->inside = pixels_between(in);
    out->whole = pixels_between(most);
    out->covers = alpha >= 1.0f;
    return true;
}

// The four sides of `whole` around `inside`.
static uint32_t around(const Plain *p, Pixels sides[4]) {
    const Pixels w = p->whole, i = p->inside;
    const uint32_t right = i.x + i.w, under = i.y + i.h;
    const Pixels all[4] = {
        { w.x, w.y, w.w, i.y - w.y }, { w.x, under, w.w, w.y + w.h - under },
        { w.x, i.y, i.x - w.x, i.h }, { right, i.y, w.x + w.w - right, i.h },
    };
    uint32_t n = 0;
    for (uint32_t k = 0; k < 4u; k++) if (all[k].w && all[k].h) sides[n++] = all[k];
    return n;
}

static void only_in(WGPURenderPassEncoder pass, Pixels p) { wgpuRenderPassEncoderSetScissorRect(pass, p.x, p.y, p.w, p.h); }

static void draw_quads(Frame *f, uint32_t start, uint32_t end) {
    UiRenderer *r = f->r;
    const QuadInst *quads = r->quads.items;
    const float least = plain_least(r);
    for (uint32_t i = start; i < end; i++) {
        Plain p;
        if (!plain_of(r, &quads[i], least, &p)) continue;
        draw_instances(f, PIPE_QUAD, &r->quads, NULL, start, i);
        start = i + 1u;
        WGPURenderPassEncoder pass = window_pass(f);
        if (!pass) return;
        Pixels sides[4];
        for (uint32_t k = 0, n = around(&p, sides); k < n; k++) {
            only_in(pass, sides[k]);
            draw_instances(f, PIPE_QUAD, &r->quads, NULL, i, i + 1u);
        }
        only_in(pass, p.inside);
        draw_instances(f, p.covers ? PIPE_PLAIN : PIPE_PLAIN_OVER, &r->quads, NULL, i, i + 1u);
        only_in(pass, (Pixels){ 0, 0, r->target.w, r->target.h });
    }
    draw_instances(f, PIPE_QUAD, &r->quads, NULL, start, end);
}

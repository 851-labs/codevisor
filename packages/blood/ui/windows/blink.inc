enum { TIMER_CARET = 0x4341, TIMER_GLASS = 0x474c };

static void stop_caret(WinShell *s) {
    if (s->caret.phase != CARET_STEADY) {
        KillTimer(s->hwnd, TIMER_CARET);
        s->caret = (WinCaret){0};
    }
}

static void sync_caret(WinShell *s, uint32_t index) {
    WinCaptionFrame *frame = &s->cap_frame;
    if (!s->win_active || !frame->valid || index >= frame->qn) {
        stop_caret(s);
        return;
    }
    WinCaret next = next_caret(s->caret, frame->quads, index);
    if (next.beat != s->caret.beat) {
        stop_caret(s);
        UINT half = GetCaretBlinkTime();
        if (!next.beat || !half || half == INFINITE || !SetTimer(s->hwnd, TIMER_CARET, half, NULL))
            return;
    }
    s->caret = next;
    paint_caret(next, frame->quads);
}

static void blink_caret(WinShell *s) {
    if (!s->win_active || !s->cap_frame.valid || s->hidden || IsIconic(s->hwnd)) {
        stop_caret(s);
        return;
    }
    if (s->caret.phase == CARET_STEADY || s->in_present)
        return;
    s->caret.phase = s->caret.phase == CARET_LIT ? CARET_DARK : CARET_LIT;
    paint_caret(s->caret, s->cap_frame.quads);
    win_redraw_caption(s);
}

static void collect_glass(WinShell *s) {
    if (!s->gpu)
        return;
    UiGlassTurn turns[32];
    uint32_t n;
    do {
        n = ui_gpu_glass(s->gpu, turns, ARRAYSIZE(turns));
        for (uint32_t i = 0; i < n; i++)
            push_event_shell(
                s,
                (HostEvent){.kind = UI_EV_GLASS, .a = (int32_t)turns[i].slot, .b = turns[i].dark, .t_ns = mono_ns()});
    } while (n == ARRAYSIZE(turns));
}

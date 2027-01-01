static bool ask_files(WinShell *s, uint32_t token, const uint8_t *bytes, uint64_t n) {
    if (!s->hwnd || !IsWindowVisible(s->hwnd) || !bytes || !n || n > INT_MAX)
        return false;
    Wire wire = {bytes, bytes + n};
    IFileDialog *panel = file_panel(&wire);
    if (!panel)
        return false;
    FilePaths paths = {.token = token};
    bool ok = SUCCEEDED(IFileDialog_Show(panel, s->hwnd)) && get_selection(panel, (bytes[0] & 9) == 8, &paths);
    IFileDialog_Release(panel);
    bool sent = answer(s, ANSWER_DIALOG, ok, token);
    if (sent && ok) {
        free(s->selection.data);
        s->selection = paths;
    } else
        free(paths.data);
    return sent;
}

uint64_t blood_ui_answers(uint64_t host, uint64_t token, uint8_t *out, uint64_t cap) {
    BORROW_SHELL(s, host);
    // Desktop activation has a reserved token beyond the 32-bit dialog ids.
    if (s && token == 0x100000000ULL) {
        size_t n = strlen(s->activation);
        if (n && out && cap >= n) {
            memcpy(out, s->activation, n);
            *s->activation = 0;
        }
        return n;
    }
    if (!s || token != s->selection.token)
        return 0;
    size_t size = s->selection.size;
    if (size && out && size <= cap) {
        memcpy(out, s->selection.data, size);
        free(s->selection.data);
        s->selection = (FilePaths){0};
    }
    return size;
}

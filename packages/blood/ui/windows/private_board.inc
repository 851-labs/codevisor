// The clipboard and the drags of tests. Its kinds are called as on the Mac.
static void clear_private_board(void) {
    free(private_text);
    private_text = NULL;
    private_len = 0;
    if (private_data) IDataObject_Release(private_data);
    private_data = NULL;
}
static void put_on_private_board(IDataObject *data) {
    clear_private_board();
    private_data = data;
    IDataObject_AddRef(data);
}
static bool is_kind(const uint8_t *type, uint64_t len, const char *kind) { return len == strlen(kind) && !memcmp(type, kind, len); }
// `file:///C:/a.png`, beside those that are there already.
static bool put_file_url(const uint8_t *url, uint64_t len) {
    static FilePaths list;
    WCHAR path[2048];
    if (len < 9 || memcmp(url, "file:///", 8)) return false;
    const int n = MultiByteToWideChar(CP_UTF8, 0, (const char *)url + 8, (int)len - 8, path, ARRAYSIZE(path) - 1);
    path[n] = 0;
    for (WCHAR *c = path; *c; c++) if (*c == L'/') *c = L'\\';
    if (n > 3 && path[n - 1] == L'\\') path[n - 1] = 0;
    const DROPFILES head = {.pFiles = sizeof head, .fWide = TRUE};
    if (!has_format(private_data, CF_HDROP)) {
        clear_items(&list);
        if (!append_bytes(&list, &head, sizeof head)) return false;
    } else list.size -= sizeof(WCHAR);
    return append_bytes(&list, path, (wcslen(path) + 1) * sizeof *path) && append_bytes(&list, L"", sizeof(WCHAR)) &&
           add_data(private_data, CF_HDROP, list.data, list.size);
}
uint64_t blood_ui_private_board(const uint8_t *type, uint64_t type_len, const uint8_t *bytes, uint64_t len, uint64_t more) {
    if (!more || !type_len) clear_private_board();
    private_board = type_len != 0;
    if (!private_board) return 1;
    if (!private_data && !(private_data = new_data())) return 0;
    if (is_kind(type, type_len, "public.file-url")) return put_file_url(bytes, len);
    if (is_kind(type, type_len, "public.png")) return add_data(private_data, format_named(L"PNG"), bytes, len);
    const bool is_link = is_kind(type, type_len, "public.url");
    if (!is_link && !is_kind(type, type_len, "public.utf8-plain-text")) return add_data(private_data, format_named(L"Codevisor trial"), bytes, len);
    // Another text goes below the first one.
    FilePaths all = {0};
    bool ok = is_link || !private_text || (append_bytes(&all, private_text, private_len) && append_bytes(&all, "\n", 1));
    ok = ok && append_bytes(&all, bytes, len);
    const int n = ok && all.size ? MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)all.data, (int)all.size, NULL, 0) : 0;
    WCHAR *text = ok ? calloc(n + 1, sizeof *text) : NULL;
    if (text && n) MultiByteToWideChar(CP_UTF8, 0, (const char *)all.data, (int)all.size, text, n);
    ok = text && (is_link || set_private_text(all.data, all.size)) && add_data(private_data, is_link ? format_named(LINK_FORMAT) : CF_UNICODETEXT, text, (n + 1) * sizeof *text);
    free(text);
    clear_items(&all);
    return ok;
}
// Drags the board over a window, or what that window lends. Gives whether the app takes it there.
uint64_t blood_ui_drag_private(uint64_t host, uint64_t phase, float x, float y) {
    BORROW_SHELL(s, host);
    if (!s || !private_data) return 0;
    const unsigned what = phase & 7, how = (unsigned)phase & ~7u;
    const uint64_t takes = s->drop_reply == ACCEPT_DROP ? s->drop_takes : 0;
    if (what == OVER) {
        clear_items(&s->hover_items);
        if (given_items(private_data, &s->hover_items, GIVEN_LISTED)) drop_event_at(s, OVER | how, x, y);
        return takes;
    }
    clear_items(&s->dropped_items);
    const bool lands = what == LAND && takes && given_items(private_data, &s->dropped_items, GIVEN_DROPPED);
    drop_event_at(s, (lands ? LAND : LEAVE) | how, x, y);
    s->drop_reply = ASK_DROP;
    return lands;
}
uint64_t blood_ui_promise_private(const uint8_t *parcel, uint64_t len) {
    IDataObject *data = data_of_parcel(parcel, len, true);
    if (!data) return 0;
    // As from another program.
    add_data(data, format_named(OWN_FORMAT), &(uint32_t){0}, 4);
    put_on_private_board(data);
    IDataObject_Release(data);
    private_board = true;
    return 1;
}
uint64_t blood_ui_arrive_private(uint64_t wait_ms) { return 1; }
// Nothing composes here but a real input method.
uint64_t blood_ui_compose_private(uint64_t host, const uint8_t *text, uint64_t len, uint64_t from, uint64_t to) { return 0; }

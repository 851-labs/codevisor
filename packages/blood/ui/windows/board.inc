static uint8_t *private_text;
static size_t private_len;
static bool set_private_text(const uint8_t *text, size_t len) {
    if (len && !text)
        return false;
    uint8_t *copy = malloc(len + 1);
    if (!copy)
        return false;
    if (len)
        memcpy(copy, text, len);
    copy[len] = 0;
    free(private_text);
    private_text = copy;
    private_len = len;
    return true;
}
uint64_t blood_ui_private_board(const uint8_t *type, uint64_t type_len, const uint8_t *bytes, uint64_t len,
                                uint64_t more) {
    if (!type_len) {
        free(private_text);
        private_text = NULL;
        private_len = 0;
        return 1;
    }
    return set_private_text(bytes, len);
}

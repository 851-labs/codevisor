// The clipboard of tests. While there is one, the program never sees the person's (private_board.inc).
static bool private_board;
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
static void clear_private_board(void);

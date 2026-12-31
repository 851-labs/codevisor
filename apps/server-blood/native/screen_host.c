#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include <ghostty/vt.h>

enum { SCROLLBACK_LINES = 10000, CONTINUATION_BYTES = 64 * 1024 };

enum { TEXT_STYLED = 0, TEXT_PLAIN = 1, TEXT_UNFINISHED = 2, TEXT_TITLE = 3, TEXT_FOLDER = 4, TEXT_REPLIES = 5 };

typedef struct {
  uint8_t *bytes;
  size_t length;
  size_t capacity;
} Buffer;

typedef struct {
  GhosttyTerminal terminal;
  Buffer replies;
  Buffer held;
} Screen;

static Screen *screen_of(uint64_t handle) { return (Screen *)(uintptr_t)handle; }

static void append(Buffer *buffer, const uint8_t *bytes, size_t length) {
  if (length == 0) return;
  if (buffer->length + length > buffer->capacity) {
    size_t capacity = (buffer->length + length) * 2;
    uint8_t *grown = realloc(buffer->bytes, capacity);
    if (grown == NULL) return;
    buffer->bytes = grown;
    buffer->capacity = capacity;
  }
  memcpy(buffer->bytes + buffer->length, bytes, length);
  buffer->length += length;
}

static void on_reply(GhosttyTerminal terminal, void *screen, const uint8_t *bytes, size_t length) {
  (void)terminal;
  append(&((Screen *)screen)->replies, bytes, length);
}

static bool configure(Screen *screen) {
  size_t lines = SCROLLBACK_LINES;
  size_t unfinished = CONTINUATION_BYTES;
  GhosttyTerminal terminal = screen->terminal;
  return ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_LINES, &lines) == GHOSTTY_SUCCESS &&
         ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_CONTINUATION_MAX_BYTES, &unfinished) == GHOSTTY_SUCCESS &&
         ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_USERDATA, screen) == GHOSTTY_SUCCESS &&
         ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_WRITE_PTY, (const void *)on_reply) == GHOSTTY_SUCCESS;
}

void codevisor_screen_free(uint64_t handle) {
  Screen *screen = screen_of(handle);
  if (screen == NULL) return;
  ghostty_terminal_free(screen->terminal);
  free(screen->replies.bytes);
  free(screen->held.bytes);
  free(screen);
}

uint64_t codevisor_screen_new(uint32_t cols, uint32_t rows) {
  Screen *screen = calloc(1, sizeof *screen);
  if (screen == NULL) return 0;
  if (ghostty_terminal_new(NULL, &screen->terminal, (uint16_t)cols, (uint16_t)rows) != GHOSTTY_SUCCESS) {
    free(screen);
    return 0;
  }
  uint64_t handle = (uint64_t)(uintptr_t)screen;
  if (configure(screen)) return handle;
  codevisor_screen_free(handle);
  return 0;
}

void codevisor_screen_write(uint64_t handle, const uint8_t *bytes, size_t length) {
  if (length > 0) ghostty_terminal_vt_write(screen_of(handle)->terminal, bytes, length);
}

int32_t codevisor_screen_resize(uint64_t handle, uint32_t cols, uint32_t rows) {
  return ghostty_terminal_resize(screen_of(handle)->terminal, (uint16_t)cols, (uint16_t)rows, 0, 0);
}

static GhosttyFormatterTerminalOptions format_options(bool styled) {
  GhosttyFormatterTerminalOptions options = {0};
  options.size = sizeof options;
  options.emit = styled ? GHOSTTY_FORMATTER_FORMAT_VT : GHOSTTY_FORMATTER_FORMAT_PLAIN;
  options.trim = true;
  options.extra.size = sizeof options.extra;
  options.extra.modes = styled;
  options.extra.scrolling_region = styled;
  options.extra.tabstops = styled;
  options.extra.pwd = styled;
  options.extra.keyboard = styled;
  options.extra.screen.size = sizeof options.extra.screen;
  options.extra.screen.cursor = styled;
  options.extra.screen.style = styled;
  options.extra.screen.hyperlink = styled;
  options.extra.screen.protection = styled;
  options.extra.screen.kitty_keyboard = styled;
  options.extra.screen.charsets = styled;
  return options;
}

static void hold_and_free(Screen *screen, uint8_t *bytes, size_t length) {
  append(&screen->held, bytes, length);
  if (bytes != NULL) ghostty_free(NULL, bytes, length);
}

static int hold_format(Screen *screen, bool styled) {
  GhosttyFormatter formatter = NULL;
  int status = ghostty_formatter_terminal_new(NULL, &formatter, screen->terminal, format_options(styled));
  if (status != GHOSTTY_SUCCESS) return status;

  uint8_t *bytes = NULL;
  size_t length = 0;
  status = ghostty_formatter_format_alloc(formatter, NULL, &bytes, &length);
  if (status == GHOSTTY_SUCCESS) hold_and_free(screen, bytes, length);
  ghostty_formatter_free(formatter);
  return status;
}

static int hold_unfinished(Screen *screen) {
  uint8_t *bytes = NULL;
  size_t length = 0;
  int status = ghostty_terminal_continuation_alloc(screen->terminal, NULL, &bytes, &length);
  if (status == GHOSTTY_SUCCESS) hold_and_free(screen, bytes, length);
  return status;
}

static int hold_string(Screen *screen, GhosttyTerminalData data) {
  GhosttyString text = {0};
  int status = ghostty_terminal_get(screen->terminal, data, &text);
  if (status == GHOSTTY_SUCCESS) append(&screen->held, text.ptr, text.len);
  return status;
}

static int hold_replies(Screen *screen) {
  append(&screen->held, screen->replies.bytes, screen->replies.length);
  screen->replies.length = 0;
  return GHOSTTY_SUCCESS;
}

static int hold(Screen *screen, int32_t kind) {
  switch (kind) {
    case TEXT_STYLED: return hold_format(screen, true);
    case TEXT_PLAIN: return hold_format(screen, false);
    case TEXT_UNFINISHED: return hold_unfinished(screen);
    case TEXT_TITLE: return hold_string(screen, GHOSTTY_TERMINAL_DATA_TITLE);
    case TEXT_FOLDER: return hold_string(screen, GHOSTTY_TERMINAL_DATA_PWD);
    default: return hold_replies(screen);
  }
}

int32_t codevisor_screen_hold(uint64_t handle, int32_t kind, uint64_t *length) {
  Screen *screen = screen_of(handle);
  screen->held.length = 0;
  int status = hold(screen, kind);
  *length = screen->held.length;
  return status;
}

uint64_t codevisor_screen_take(uint64_t handle, uint8_t *out, size_t capacity) {
  Screen *screen = screen_of(handle);
  size_t length = screen->held.length < capacity ? screen->held.length : capacity;
  if (length > 0) memcpy(out, screen->held.bytes, length);
  free(screen->held.bytes);
  screen->held = (Buffer){0};
  return length;
}

static uint32_t read_number(Screen *screen, GhosttyTerminalData data) {
  uint64_t value = 0;
  ghostty_terminal_get(screen->terminal, data, &value);
  return (uint32_t)value;
}

uint32_t codevisor_screen_number(uint64_t handle, int32_t which) {
  static const GhosttyTerminalData numbers[] = {
      GHOSTTY_TERMINAL_DATA_COLS,     GHOSTTY_TERMINAL_DATA_ROWS,           GHOSTTY_TERMINAL_DATA_CURSOR_X,
      GHOSTTY_TERMINAL_DATA_CURSOR_Y, GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN,
  };
  return read_number(screen_of(handle), numbers[which]);
}

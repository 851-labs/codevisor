#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <time.h>
#include <unistd.h>

#include "quickjs.h"

#ifdef __APPLE__
extern int sandbox_init(const char *profile, uint64_t flags, char **problem);
#endif

enum { DONE = 0, OUT_OF_TIME = 1, BROKEN = 2 };
enum { PREPARING = 0, RUNNING = 1, DRAWING = 2 };

static const int64_t REPORTING_NS = 2000000000;
static const size_t REPORTING_BYTES = 32 * 1024 * 1024;
static const char SCRIPT_NAME[] = "codevisor-code-executor.js";

extern const char codevisor_sandbox_preparing[];
extern const size_t codevisor_sandbox_preparing_length;
extern const char codevisor_sandbox_running[];
extern const size_t codevisor_sandbox_running_length;
extern const char codevisor_sandbox_drawing[];
extern const size_t codevisor_sandbox_drawing_length;

typedef struct {
  const char *text;
  size_t length;
} Program;

typedef struct {
  char *bytes;
  size_t length;
  size_t capacity;
} Posts;

typedef struct {
  JSRuntime *runtime;
  JSContext *context;
  JSValue desk;
  Posts posts;
  size_t memory;
  int64_t allowed_ns;
  int64_t entered_at;
  bool is_spoken;
} Room;

static Room *room_of(uint64_t handle) { return (Room *)(uintptr_t)handle; }

static int64_t now_ns(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (int64_t)now.tv_sec * 1000000000 + now.tv_nsec;
}

static bool is_out_of_time(const Room *room) { return now_ns() - room->entered_at >= room->allowed_ns; }

static int on_interrupt(JSContext *context, void *room) {
  (void)context;
  return is_out_of_time(room);
}

static void enter(Room *room) { room->entered_at = now_ns(); }

static int leave(Room *room, int outcome) {
  bool is_late = is_out_of_time(room);
  room->allowed_ns -= now_ns() - room->entered_at;
  if (room->allowed_ns < 0) room->allowed_ns = 0;
  return outcome != DONE && is_late ? OUT_OF_TIME : outcome;
}

static bool make_space(Posts *posts, size_t length) {
  if (posts->length + length <= posts->capacity) return true;
  size_t capacity = (posts->length + length) * 2;
  char *grown = realloc(posts->bytes, capacity);
  if (grown == NULL) return false;
  posts->bytes = grown;
  posts->capacity = capacity;
  return true;
}

static void keep(Room *room, const char *text, size_t length) {
  if (!make_space(&room->posts, length)) return;
  memcpy(room->posts.bytes + room->posts.length, text, length);
  room->posts.length += length;
}

static void write_all(const char *text, size_t length) {
  while (length > 0) {
    ssize_t sent = write(STDOUT_FILENO, text, length);
    if (sent < 0 && errno == EINTR) continue;
    if (sent <= 0) _exit(1);
    text += sent;
    length -= (size_t)sent;
  }
}

static void speak_out(Room *room, const char *text, size_t length) {
  int64_t began = now_ns();
  write_all(text, length);
  write_all("\n", 1);
  room->allowed_ns += now_ns() - began;
}

static JSValue on_post(JSContext *context, JSValueConst self, int count, JSValueConst *given) {
  (void)self;
  Room *room = JS_GetContextOpaque(context);
  size_t length;
  const char *text = count > 0 ? JS_ToCStringLen(context, &length, given[0]) : NULL;
  if (text == NULL) return JS_EXCEPTION;
  if (room->is_spoken) speak_out(room, text, length);
  else keep(room, text, length);
  JS_FreeCString(context, text);
  return JS_UNDEFINED;
}

static int speak(Room *room, const char *text, size_t length, JSValueConst value) {
  JSContext *context = room->context;
  JSValue spoken = JS_NewStringLen(context, text, length);
  if (JS_IsException(spoken)) return BROKEN;
  JSValueConst given[] = {spoken, value};
  JSValue heard = JS_Call(context, room->desk, JS_UNDEFINED, 2, given);
  JS_FreeValue(context, spoken);
  int outcome = JS_IsException(heard) ? BROKEN : DONE;
  JS_FreeValue(context, heard);
  return outcome;
}

static int say(Room *room, const char *text, JSValueConst value) { return speak(room, text, strlen(text), value); }

static int report(Room *room) {
  if (is_out_of_time(room)) return OUT_OF_TIME;
  JSValue problem = JS_GetException(room->context);
  int64_t allowed = room->allowed_ns;
  room->allowed_ns += REPORTING_NS;
  JS_SetMemoryLimit(room->runtime, room->memory + REPORTING_BYTES);
  int outcome = say(room, "{\"kind\":\"failed\"}", problem);
  JS_SetMemoryLimit(room->runtime, room->memory);
  room->allowed_ns = allowed;
  JS_FreeValue(room->context, problem);
  return outcome;
}

static int settle_jobs(Room *room) {
  JSContext *context;
  while (true) {
    int ran = JS_ExecutePendingJob(room->runtime, &context);
    if (ran < 0) return report(room);
    if (ran == 0) break;
    if (is_out_of_time(room)) return OUT_OF_TIME;
  }
  return say(room, "{\"kind\":\"rest\"}", JS_UNDEFINED);
}

static Program program_of(int32_t program) {
  if (program == PREPARING) return (Program){codevisor_sandbox_preparing, codevisor_sandbox_preparing_length};
  if (program == DRAWING) return (Program){codevisor_sandbox_drawing, codevisor_sandbox_drawing_length};
  return (Program){codevisor_sandbox_running, codevisor_sandbox_running_length};
}

static int furnish(Room *room, int32_t program) {
  Program source = program_of(program);
  JSContext *context = room->context;
  JSValue evaluated = JS_Eval(context, source.text, source.length, SCRIPT_NAME, JS_EVAL_TYPE_GLOBAL);
  bool is_broken = JS_IsException(evaluated);
  JS_FreeValue(context, evaluated);
  if (is_broken) return BROKEN;

  JSValue global = JS_GetGlobalObject(context);
  JSValue make = JS_GetPropertyStr(context, global, "desk");
  JSAtom name = JS_NewAtom(context, "desk");
  JS_DeleteProperty(context, global, name, 0);
  JS_FreeAtom(context, name);
  JSValue post = JS_NewCFunction(context, on_post, "post", 1);
  JSValueConst given[] = {post};
  room->desk = JS_Call(context, make, JS_UNDEFINED, 1, given);
  JS_FreeValue(context, post);
  JS_FreeValue(context, make);
  JS_FreeValue(context, global);
  return JS_IsException(room->desk) ? BROKEN : DONE;
}

void codevisor_sandbox_close(uint64_t handle) {
  Room *room = room_of(handle);
  if (room == NULL) return;
  JS_FreeValue(room->context, room->desk);
  JS_FreeContext(room->context);
  JS_FreeRuntime(room->runtime);
  free(room->posts.bytes);
  free(room);
}

uint64_t codevisor_sandbox_open(int32_t program, uint64_t memory, uint64_t stack, int64_t allowed_ns) {
  Room *room = calloc(1, sizeof(Room));
  if (room == NULL) return 0;
  room->runtime = JS_NewRuntime();
  room->context = room->runtime == NULL ? NULL : JS_NewContext(room->runtime);
  if (room->context == NULL) return 0;
  room->desk = JS_UNDEFINED;
  room->memory = memory;
  room->allowed_ns = allowed_ns;
  room->is_spoken = program == RUNNING;
  JS_SetContextOpaque(room->context, room);
  JS_SetMemoryLimit(room->runtime, memory);
  JS_SetMaxStackSize(room->runtime, stack);
  JS_SetInterruptHandler(room->runtime, on_interrupt, room);
  enter(room);
  if (leave(room, furnish(room, program)) == DONE) return (uint64_t)(uintptr_t)room;
  codevisor_sandbox_close((uint64_t)(uintptr_t)room);
  return 0;
}

void codevisor_sandbox_allow(uint64_t handle, int64_t allowed_ns) { room_of(handle)->allowed_ns = allowed_ns; }

int32_t codevisor_sandbox_tell(uint64_t handle, const char *text, size_t length) {
  Room *room = room_of(handle);
  enter(room);
  int outcome = speak(room, text, length, JS_UNDEFINED);
  return leave(room, outcome == DONE ? DONE : report(room));
}

int32_t codevisor_sandbox_settle(uint64_t handle) {
  Room *room = room_of(handle);
  enter(room);
  return leave(room, settle_jobs(room));
}

int32_t codevisor_sandbox_run(uint64_t handle, const char *script, size_t length) {
  Room *room = room_of(handle);
  char *ended = malloc(length + 1);
  if (ended == NULL) return BROKEN;
  memcpy(ended, script, length);
  ended[length] = 0;
  enter(room);
  JSValue started = JS_Eval(room->context, ended, length, SCRIPT_NAME, JS_EVAL_TYPE_GLOBAL);
  bool is_refused = JS_IsException(started);
  int outcome = is_refused ? report(room) : say(room, "{\"kind\":\"started\"}", started);
  JS_FreeValue(room->context, started);
  free(ended);
  if (is_refused || outcome != DONE) return leave(room, outcome);
  return leave(room, settle_jobs(room));
}

uint64_t codevisor_sandbox_posted(uint64_t handle) { return room_of(handle)->posts.length; }

uint64_t codevisor_sandbox_take(uint64_t handle, char *out, size_t capacity) {
  Posts *posts = &room_of(handle)->posts;
  size_t length = posts->length < capacity ? posts->length : capacity;
  if (length > 0) memcpy(out, posts->bytes, length);
  free(posts->bytes);
  *posts = (Posts){0};
  return length;
}

static bool forbid(int resource, rlim_t most) {
  struct rlimit limit = {most, most};
  return setrlimit(resource, &limit) == 0;
}

int32_t codevisor_sandbox_lock_down(void) {
#ifdef __APPLE__
  char *problem = NULL;
  if (sandbox_init("(version 1)(deny default)", 0, &problem) != 0) return -1;
#endif
  bool is_locked = forbid(RLIMIT_CORE, 0) && forbid(RLIMIT_NOFILE, 3);
  return is_locked ? 0 : -1;
}

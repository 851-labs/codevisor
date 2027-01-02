// The message buses of the desktop. Its settings, file dialogs and notices come over them, and so do input methods on
// X11 and screen readers. Everything here runs on the thread that polls, and nothing waits for an answer, except where
// it says so.
#pragma once
#include <dbus/dbus.h>
#include <poll.h>
#include <stdint.h>

typedef enum { BUS_SESSION, BUS_READERS, BUS_COUNT } BusName;

// The line to a bus, made by the first call. NULL when there is none, and then nobody asks again.
DBusConnection *bus_session(void);
// The line to a bus that is there already, or NULL.
DBusConnection *bus_line(BusName name);
// Gives the answer to a call of somebody else, or NULL when it is for another one of those who serve the same bus.
typedef DBusMessage *(*BusServes)(DBusMessage *call);
// From now on others find us on the session bus under this name, for example a second copy of the app.
void bus_answer_as(const char *name, BusServes serve);
// And no longer under this one.
void bus_forget_name(const char *name);
// The one where screen readers are, which ask us things too.
DBusConnection *bus_readers(const char *address, BusServes serve);

// Sends `call`, which is then gone, and has `answer` told. It gets NULL when there was no answer, or an error.
typedef void (*BusAnswer)(void *context, DBusMessage *answer);
void bus_ask(DBusConnection *to, DBusMessage *call, BusAnswer answer, void *context);
// Sends a call or a signal that nobody answers.
void bus_say(DBusConnection *to, DBusMessage *message);
// Hears the signals of an interface. Call it once for each.
typedef void (*BusNews)(DBusMessage *signal);
void bus_hear(DBusConnection *to, const char *interface, const char *rule, BusNews news);
// Waits until `done` says so, or until `until` on the clock of the probe. For what the first frame needs.
void bus_wait(DBusConnection *to, bool (*done)(void), uint64_t until);

// What to poll for, one for each bus. Afterwards bus_read() handles what came.
void bus_sleeps(struct pollfd out[BUS_COUNT]);
void bus_read(void);
// What came before, and wasn't handled. Call it before a sleep.
void bus_handle(void);

// ---- Reading messages

// The next argument of a call, and `at` is then behind it. False when it is something else.
bool bus_takes(DBusMessageIter *at, int type, void *out);
// Goes into variants until there is something else. False at the end of a message.
bool bus_enter(DBusMessageIter *at);
bool bus_text(DBusMessageIter at, const char **out);
bool bus_number(DBusMessageIter at, int64_t *out); // Any whole number, and a bool.
bool bus_fraction(DBusMessageIter at, double *out);

// A property of an object that others ask for, with the type of its value.
typedef struct { const char *name, *type; void (*put)(DBusMessageIter *to); } BusProperty;
// Answers a question for one or all properties of an interface, or gives NULL when the call is another one.
DBusMessage *bus_properties(DBusMessage *call, const char *interface, const BusProperty *all, size_t count);

// ---- Writing

void bus_puts(DBusMessageIter *to, const char *text);
void bus_puti(DBusMessageIter *to, int32_t number);
void bus_putb(DBusMessageIter *to, bool is);
void bus_putd(DBusMessageIter *to, double number);

// Options, a{sv}

// Finds the one of this name, and `out` is then at its value.
bool bus_option_of(const DBusMessageIter *all, const char *name, DBusMessageIter *out);
void bus_option(DBusMessageIter *all, const char *name, int type, const void *value);
// A path, which D-Bus sends as bytes that end with a zero.
void bus_option_path(DBusMessageIter *all, const char *name, const char *path);

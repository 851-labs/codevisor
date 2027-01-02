// What a portal asks the person for an app, with a dialog of the desktop. Its answer is a signal, which can come before
// the call has returned.
#pragma once
#include "bus.h"

#define PORTAL "org.freedesktop.portal.Desktop"
#define PORTAL_PATH "/org/freedesktop/portal/desktop"

typedef struct Request Request;
// The portal's own numbers, and then that nothing on this desktop asks such a thing.
typedef enum { REQUEST_DONE, REQUEST_CANCELLED, REQUEST_FAILED, REQUEST_UNKNOWN } RequestEnd;
// `results` has options, a{sv}, and is NULL for REQUEST_UNKNOWN. The request is gone.
typedef void (*RequestAnswer)(void *context, RequestEnd how, const DBusMessageIter *results);
// NULL without a bus.
Request *request_new(RequestAnswer answer, void *context);
// Writes its name into the options of its call, and that the dialog belongs to the window.
void request_name(const Request *r, DBusMessageIter *options);
// Takes the call. `answer` may come at once.
void request_send(Request *r, DBusMessage *call);
// The dialog closes, and nobody hears of it any more.
void request_drop(Request *r);

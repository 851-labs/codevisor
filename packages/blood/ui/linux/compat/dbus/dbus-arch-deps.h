// What D-Bus's own headers want to know about the processor. The system has this file too, but every distribution keeps
// it in another folder, which a build would have to know. All 64-bit Linux is the same here.
#pragma once
#include <dbus/dbus-macros.h>

DBUS_BEGIN_DECLS

#define DBUS_HAVE_INT64 1
_DBUS_GNUC_EXTENSION typedef long dbus_int64_t;
_DBUS_GNUC_EXTENSION typedef unsigned long dbus_uint64_t;
#define DBUS_INT64_MODIFIER "l"
#define DBUS_INT64_CONSTANT(val) (_DBUS_GNUC_EXTENSION(val##L))
#define DBUS_UINT64_CONSTANT(val) (_DBUS_GNUC_EXTENSION(val##UL))
#define DBUS_SIZEOF_VOID_P 8
typedef int dbus_int32_t;
typedef unsigned int dbus_uint32_t;
typedef short dbus_int16_t;
typedef unsigned short dbus_uint16_t;
// The oldest that has all we call. Nothing of ours asks for more.
#define DBUS_MAJOR_VERSION 1
#define DBUS_MINOR_VERSION 12
#define DBUS_MICRO_VERSION 0
#define DBUS_VERSION_STRING "1.12.0"
#define DBUS_VERSION ((1 << 16) | (12 << 8) | (0))

DBUS_END_DECLS

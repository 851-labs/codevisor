// The app's item in the tray of the desktop, for blood_ui_app_set_item() of ../host/app.blood. See tray.c.
#pragma once
#include "wire.h"
#include <dbus/dbus.h>

// Shows the item of `wire`, changes it, or takes it away when `len` is 0. False when the app can't be reached without a
// window, as there is no session bus.
bool tray_put(uint64_t app, uint32_t token, const uint8_t *wire, size_t len);
// The person set other colors.
void tray_restyle(void);

// ---- tray_menu.c

#define TRAY_MENU_PATH "/StatusNotifierItem/Menu"
// Takes the menu of the item, as `Menu.encode` writes it. A choice goes to `app` with `token`.
bool tray_menu_put(uint64_t app, uint32_t token, Wire *wire);
DBusMessage *tray_menu_answer(DBusMessage *call);

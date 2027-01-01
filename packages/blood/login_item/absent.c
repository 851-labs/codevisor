// Not there yet: on Linux a file in ~/.config/autostart, on Windows the startup task of the installed app.
#include <stdbool.h>
#include <stdint.h>

uint64_t login_item_status(void) { return 0; }
uint64_t login_item_set(bool on) { (void)on; return 0; }
void login_item_show_settings(void) {}

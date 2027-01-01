// What login_item.c says and does, as an installed version and as one that somebody built: see test.sh.
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

uint64_t login_item_status(void);
uint64_t login_item_set(bool on);

int main(int count, char **words) {
    const char *what = count > 1 ? words[1] : "";
    const uint64_t is = !strcmp(what, "on") ? login_item_set(true) : !strcmp(what, "off") ? login_item_set(false) : login_item_status();
    (void)puts((const char *const[]){ "unavailable", "off", "on" }[is]);
    return 0;
}

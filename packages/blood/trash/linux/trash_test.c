// Moves each path of the command line to the Trash and says how many went: see test.sh.
#include <stdint.h>
#include <stdio.h>
#include <string.h>

uint64_t blood_trash_put(const uint8_t *path, uint64_t length);

int main(int count, char **paths) {
    int gone = 0;
    for (int i = 1; i < count; i++) gone += blood_trash_put((const uint8_t *)paths[i], strlen(paths[i])) == 1u;
    printf("%d\n", gone);
    return 0;
}

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

uint64_t cv_markup_pdf(const uint8_t *path, uint64_t length, uint64_t number, const uint8_t *out, uint64_t size);

int main(int count, char **words) {
    if (count != 4) return 2;
    const char *from = words[1], *to = words[3];
    printf("%d\n", (int)cv_markup_pdf((const uint8_t *)from, strlen(from), strtoull(words[2], NULL, 10), (const uint8_t *)to, strlen(to)));
    return 0;
}

#include <stdint.h>
#include <stdio.h>
#include <string.h>

uint64_t codevisor_https_open(uint64_t limit);
void codevisor_https_stay_local(uint64_t handle);
int32_t codevisor_https_header(uint64_t handle, const uint8_t *line, size_t length);
int32_t codevisor_https_send(uint64_t handle, const uint8_t *url, size_t url_length, const uint8_t *method,
                             size_t method_length, const uint8_t *body, size_t body_length, uint64_t timeout_ms);
uint64_t codevisor_https_status(uint64_t handle);
uint64_t codevisor_https_body_length(uint64_t handle);
uint64_t codevisor_https_answer_header(uint64_t handle, const uint8_t *name, size_t length, uint8_t *out, size_t capacity);
void codevisor_https_close(uint64_t handle);

enum { LIMIT = 4 << 20, TIMEOUT_MS = 3000 };

static const uint8_t *bytes(const char *text) { return (const uint8_t *)text; }

int main(int count, char **urls) {
    const char *header = "X-Test: sent", *body = "{\"one\":1}\ntwo", *name = "X-Answer";
    for (int i = 1; i < count; i++) {
        char answer[64] = {0};
        const uint64_t handle = codevisor_https_open(LIMIT);
        codevisor_https_header(handle, bytes(header), strlen(header));
        if (strncmp(urls[i], "http:", 5) == 0) codevisor_https_stay_local(handle);
        const int32_t code = codevisor_https_send(handle, bytes(urls[i]), strlen(urls[i]), bytes("POST"), 4, bytes(body), strlen(body), TIMEOUT_MS);
        codevisor_https_answer_header(handle, bytes(name), strlen(name), (uint8_t *)answer, sizeof answer - 1);
        printf("%d %d %d %s\n", code, (int)codevisor_https_status(handle), (int)codevisor_https_body_length(handle), answer);
        codevisor_https_close(handle);
    }
    return 0;
}

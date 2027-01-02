// dialer_test ADDRESS PATH: asks for a page over a line of the dialer, and prints the first line of the answer and its size.
#include <winsock2.h>
#include <ws2tcpip.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

int32_t codevisor_dial_bridge(SOCKET near_end, uint16_t port, const uint8_t *address, uint64_t length, int32_t is_local, uint64_t patience_ms);

enum { PATIENCE_MS = 8000 };

static SOCKET dial(const char *address) {
    SOCKADDR_IN at = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)}, own;
    int size = sizeof at, own_size = sizeof own;
    const SOCKET listener = socket(AF_INET, SOCK_STREAM, 0), near_end = socket(AF_INET, SOCK_STREAM, 0);
    bind(listener, (SOCKADDR *)&at, size);
    listen(listener, 1);
    getsockname(listener, (SOCKADDR *)&at, &size);
    connect(near_end, (SOCKADDR *)&at, size);
    const SOCKET far_end = accept(listener, NULL, NULL);
    getsockname(near_end, (SOCKADDR *)&own, &own_size);
    const int32_t code = codevisor_dial_bridge(far_end, ntohs(own.sin_port), (const uint8_t *)address, strlen(address), !strncmp(address, "http:", 5), PATIENCE_MS);
    closesocket(far_end);
    closesocket(listener);
    return code ? INVALID_SOCKET : near_end;
}

int main(int count, char **words) {
    WSADATA data;
    char question[600], answer[4096], first[64] = "nothing";
    long long size = 0;
    if (count != 3 || WSAStartup(MAKEWORD(2, 2), &data)) return 2;
    const SOCKET line = dial(words[1]);
    const int length = snprintf(question, sizeof question, "GET %s HTTP/1.1\r\nHost: %s\r\nUser-Agent: test\r\nConnection: close\r\n\r\n", words[2], strstr(words[1], "//") + 2);
    send(line, question, length, 0);
    for (int got; (got = recv(line, answer, sizeof answer, 0)) > 0; size += got)
        if (!size) snprintf(first, sizeof first, "%.*s", (int)strcspn(answer, "\r"), answer);
    printf("%s %lld\n", first, size);
    return 0;
}

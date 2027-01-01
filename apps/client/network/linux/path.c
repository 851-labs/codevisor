#define _GNU_SOURCE
#include <linux/rtnetlink.h>
#include <pthread.h>
#include <stdint.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

static int watch_routes(void) {
    int fd = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC | SOCK_NONBLOCK, NETLINK_ROUTE);
    if (fd < 0) return -1;
    struct sockaddr_nl address = {
        .nl_family = AF_NETLINK,
        .nl_groups = RTMGRP_LINK | RTMGRP_IPV4_IFADDR | RTMGRP_IPV6_IFADDR | RTMGRP_IPV4_ROUTE | RTMGRP_IPV6_ROUTE
    };
    if (bind(fd, (struct sockaddr *)&address, sizeof(address)) == 0) return fd;
    close(fd);
    return -1;
}

uint64_t client_path_generation(void) {
    static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
    static int fd = -2;
    static uint64_t generation;
    static int64_t asleep;
    pthread_mutex_lock(&lock);
    if (fd == -2) fd = watch_routes();
    if (fd >= 0) {
        char byte;
        for (int i = 0; i < 64 && recv(fd, &byte, 1, MSG_TRUNC) > 0; ++i) generation++;
    }
    struct timespec boot, awake;
    if (!clock_gettime(CLOCK_BOOTTIME, &boot) && !clock_gettime(CLOCK_MONOTONIC, &awake)) {
        int64_t delta = (boot.tv_sec - awake.tv_sec) * 1000 + (boot.tv_nsec - awake.tv_nsec) / 1000000;
        if (delta > asleep + 50) { asleep = delta; generation++; }
    }
    uint64_t result = generation;
    pthread_mutex_unlock(&lock);
    return result;
}

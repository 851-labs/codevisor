#define _DEFAULT_SOURCE
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

uint64_t cv_voice_open(uint64_t);
uint64_t cv_voice_status(uint64_t);
uint64_t cv_voice_read(uint64_t, uint8_t *, uint64_t);
uint64_t cv_voice_write(uint64_t, const uint8_t *, uint64_t);
void cv_voice_close(uint64_t);

static void close_device(uint64_t handle) {
    cv_voice_close(handle);
    usleep(150000);
    assert(system("pw-link -o | grep -q '^codevisor_'") != 0);
}

static void exercise(int duplex) {
    uint64_t handle = cv_voice_open(duplex);
    assert(handle);
    for (int i = 0; i < 3000 && !cv_voice_status(handle); ++i) usleep(1000);
    assert(cv_voice_status(handle) == 1);
    assert((system("pw-link -o | grep -q '^codevisor_mic_'") == 0) == duplex);
    assert((system("pw-link -o | grep -q '^codevisor_speaker_'") == 0) == duplex);
    uint8_t frame[1920] = {0};
    int sent = 0, received = 0;
    for (int i = 0; i < 600; ++i) {
        assert(cv_voice_status(handle) == 1);
        if (cv_voice_read(handle, frame, sizeof frame)) ++received;
        if (cv_voice_write(handle, frame, sizeof frame)) ++sent;
        usleep(2000);
    }
    printf("%s played %d frames, captured %d\n", duplex ? "call" : "preview", sent, received);
    assert(sent >= 40 && (duplex ? received >= 40 : received == 0));
    close_device(handle);
}

static uint64_t wait_for(uint64_t handle, uint64_t status) {
    for (int i = 0; i < 3000 && cv_voice_status(handle) != status; ++i) usleep(1000);
    return cv_voice_status(handle);
}

static void follow_default(void) {
    assert(system("pactl load-module module-null-sink sink_name=voice_other >/dev/null && pactl set-default-sink voice_test") == 0);
    uint64_t handle = cv_voice_open(1);
    assert(wait_for(handle, 1) == 1);
    for (int i = 0; i < 300; ++i, usleep(1000)) assert(cv_voice_status(handle) == 1);
    assert(system("pactl set-default-sink voice_other") == 0);
    assert(wait_for(handle, 4) == 4);
    close_device(handle);
    handle = cv_voice_open(1);
    assert(wait_for(handle, 1) == 1);
    close_device(handle);
    puts("call followed another speaker");
}

int main(void) {
    exercise(0);
    exercise(1);
    follow_default();
    int delays[] = {0, 1, 3, 7, 10, 15, 25, 50};
    for (size_t i = 0; i < sizeof delays / sizeof delays[0]; ++i) {
        uint64_t handle = cv_voice_open(1);
        assert(handle);
        for (int j = 0; j < delays[i]; ++j) {
            cv_voice_status(handle);
            usleep(1000);
        }
        close_device(handle);
    }
}

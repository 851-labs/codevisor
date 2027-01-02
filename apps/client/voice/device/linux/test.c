#define _DEFAULT_SOURCE
#include <assert.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

uint64_t cv_voice_open(uint64_t);
uint64_t cv_voice_status(uint64_t);
uint64_t cv_voice_read(uint64_t, uint8_t *, uint64_t);
uint64_t cv_voice_cancels_echo(uint64_t);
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
    assert(!cv_voice_cancels_echo(handle));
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

static int hear(uint64_t handle, int ms) {
    uint8_t frame[1920] = {0};
    int heard = 0;
    for (int i = 0; i < ms / 2; ++i, usleep(2000)) {
        assert(cv_voice_status(handle) == 1);
        heard += cv_voice_read(handle, frame, sizeof frame) != 0;
        cv_voice_write(handle, frame, sizeof frame);
    }
    return heard;
}

static void follow_default(void) {
    assert(system("pactl load-module module-null-sink sink_name=voice_other >/dev/null && pactl set-default-sink voice_test") == 0);
    uint64_t handle = cv_voice_open(1);
    assert(wait_for(handle, 1) == 1);
    hear(handle, 300);
    assert(system("pactl set-default-sink voice_other && pactl set-default-source voice_other.monitor") == 0);
    const int heard = hear(handle, 1500);
    assert(system("pw-link -l | grep -A3 '^voice_other:playback' | grep -q 'Codevisor\\|Voice'") == 0);
    assert(system("pactl set-default-sink voice_test && pactl set-default-source voice_mic.monitor") == 0);
    printf("call went along to another device, and heard %d frames meanwhile\n", heard);
    assert(heard >= 60 && hear(handle, 1500) >= 60);
    close_device(handle);
}

static void use_the_canceller_that_is_on(void) {
    assert(system("pactl load-module module-echo-cancel source_name=clean sink_name=heard aec_method=webrtc source_master=voice_mic.monitor sink_master=voice_test >/dev/null && pactl set-default-source clean") == 0);
    for (int both = 0; both < 2; ++both) {
        assert(!both || system("pactl set-default-sink heard") == 0);
        uint64_t handle = cv_voice_open(1);
        assert(wait_for(handle, 1) == 1 && cv_voice_cancels_echo(handle) == (uint64_t)both);
        close_device(handle);
    }
    assert(system("pactl set-default-sink voice_test && pactl set-default-source voice_mic.monitor") == 0);
    uint64_t handle = cv_voice_open(1);
    assert(wait_for(handle, 1) == 1 && !cv_voice_cancels_echo(handle));
    assert(system("pactl set-default-sink heard && pactl set-default-source clean") == 0);
    assert(wait_for(handle, 4) == 4);
    close_device(handle);
    assert(system("pactl unload-module module-echo-cancel && pactl set-default-sink voice_test && pactl set-default-source voice_mic.monitor") == 0);
    puts("a canceller of the system is used, when it has both the microphone and the speakers");
}

static double seconds(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return now.tv_sec + now.tv_nsec / 1e9;
}

static pid_t talk(void) {
    assert(system("pactl load-module module-null-sink sink_name=voice_mic >/dev/null && pactl set-default-sink voice_test && pactl set-default-source voice_mic.monitor") == 0);
    pid_t talking = fork();
    if (talking == 0) {
        execlp("paplay", "paplay", "--raw", "--rate=48000", "--channels=1", "--format=s16le", "-d", "voice_mic", "/dev/zero", (char *)NULL);
        _exit(1);
    }
    assert(talking > 0);
    usleep(300000);
    return talking;
}

static void hear_everything(void) {
    pid_t talking = talk();
    for (int round = 0; round < 4; ++round) {
        uint64_t handle = cv_voice_open(1);
        assert(wait_for(handle, 1) == 1);
        uint8_t frame[1920] = {0};
        int heard = 0;
        const double end = seconds() + 3;
        for (double play_at = 0, now; (now = seconds()) < end; usleep(5000)) {
            assert(cv_voice_status(handle) == 1);
            heard += cv_voice_read(handle, frame, sizeof frame) != 0;
            if (now >= play_at && cv_voice_write(handle, frame, sizeof frame)) play_at = play_at + 0.04 < now ? now + 0.02 : play_at + 0.02;
        }
        printf("heard %d frames in three seconds\n", heard);
        assert(heard >= 140);
        close_device(handle);
    }
    assert(kill(talking, SIGTERM) == 0 && waitpid(talking, NULL, 0) == talking);
}

int main(void) {
    setvbuf(stdout, NULL, _IOLBF, 0);
    exercise(0);
    exercise(1);
    hear_everything();
    follow_default();
    use_the_canceller_that_is_on();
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

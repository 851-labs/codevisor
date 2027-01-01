// Wakes every window of the app, from any thread. The loop then takes the events of the workers itself.
// Weak, because a program without windows can use workers too.
__attribute__((weak)) void blood_windows_wake(void);
void wake_window(void) { if (blood_windows_wake) blood_windows_wake(); }

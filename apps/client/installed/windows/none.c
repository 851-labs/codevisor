#include <stddef.h>
#include <stdint.h>

int64_t installed_build(void) { return 0; }
int64_t installed_claim(const uint8_t *path, size_t length) { (void)path; (void)length; return 1; }
int64_t installed_has_own_server(const uint8_t *data, size_t length) { (void)data; (void)length; return 0; }
int64_t installed_is_own(int64_t process) { (void)process; return 0; }
void installed_start_agent(const uint8_t *name, size_t length) { (void)name; (void)length; }
int64_t installed_agent_answer(void) { return 0; }
int64_t installed_look_at_data(const uint8_t *path, size_t length) { (void)path; (void)length; return 1; }
int64_t installed_has_window(void) { return 1; }
void installed_crash_quietly(const uint8_t *path, size_t length) { (void)path; (void)length; }
void installed_crash_as_usual(void) {}
void installed_quit_without_asking(void) {}

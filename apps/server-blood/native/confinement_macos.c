#include "confinement.h"

#include <stddef.h>
#include <stdint.h>
#include <sys/resource.h>

enum { STANDARD_STREAMS = 3 };

extern int sandbox_init(const char *profile, uint64_t flags, char **problem);

static bool forbid(int resource, rlim_t most) {
  struct rlimit limit = {most, most};
  return setrlimit(resource, &limit) == 0;
}

bool confine_process(void) {
  if (!forbid(RLIMIT_CORE, 0) || !forbid(RLIMIT_NOFILE, STANDARD_STREAMS)) return false;
  char *problem = NULL;
  return sandbox_init("(version 1)(deny default)", 0, &problem) == 0;
}

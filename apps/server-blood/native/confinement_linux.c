#define _GNU_SOURCE
#include "confinement.h"

#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <unistd.h>

#if defined(__x86_64__)
#define OWN_ARCHITECTURE AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define OWN_ARCHITECTURE AUDIT_ARCH_AARCH64
#else
#error "The system call filter doesn't know this processor"
#endif

#define COUNT(list) (sizeof(list) / sizeof(list)[0])
#define ARGUMENT(at) (offsetof(struct seccomp_data, args) + (at) * sizeof(uint64_t))
#define LOAD(offset) (struct sock_filter) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offset)
#define ANSWER(action) (struct sock_filter) BPF_STMT(BPF_RET | BPF_K, action)
#define UNLESS_EQUAL(value, skipped) (struct sock_filter) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, value, 0, skipped)
#define WHEN_SET(bits, skipped) (struct sock_filter) BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, bits, skipped, 0)

enum { MOST_STEPS = 256, PROTECTION = 2, STANDARD_STREAMS = 3 };

static const uint32_t HARMLESS[] = {
    SYS_read,          SYS_write,           SYS_readv,        SYS_writev,          SYS_ppoll,
    SYS_futex,         SYS_munmap,          SYS_mremap,       SYS_madvise,         SYS_brk,
    SYS_clock_gettime, SYS_clock_nanosleep, SYS_nanosleep,    SYS_gettimeofday,    SYS_sched_yield,
    SYS_getrandom,     SYS_getpid,          SYS_gettid,       SYS_rt_sigreturn,    SYS_rt_sigaction,
    SYS_rt_sigprocmask, SYS_sigaltstack,    SYS_restart_syscall, SYS_exit,         SYS_exit_group,
#if defined(__x86_64__)
    SYS_poll,          SYS_time,
#endif
};
static const uint32_t MAPPING[] = {SYS_mmap, SYS_mprotect};

typedef struct {
  struct sock_filter steps[MOST_STEPS];
  unsigned short length;
} Filter;

static void add(Filter *filter, struct sock_filter step) { filter->steps[filter->length++] = step; }

static void refuse_other_architectures(Filter *filter) {
  add(filter, LOAD(offsetof(struct seccomp_data, arch)));
  add(filter, (struct sock_filter)BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, OWN_ARCHITECTURE, 1, 0));
  add(filter, ANSWER(SECCOMP_RET_KILL_PROCESS));
}

static void allow(Filter *filter, uint32_t call) {
  add(filter, UNLESS_EQUAL(call, 1));
  add(filter, ANSWER(SECCOMP_RET_ALLOW));
}

static void allow_without_code(Filter *filter, uint32_t call) {
  add(filter, UNLESS_EQUAL(call, 4));
  add(filter, LOAD(ARGUMENT(PROTECTION)));
  add(filter, WHEN_SET(PROT_EXEC, 1));
  add(filter, ANSWER(SECCOMP_RET_ALLOW));
  add(filter, ANSWER(SECCOMP_RET_ERRNO | EPERM));
}

static Filter own_filter(void) {
  Filter filter = {0};
  refuse_other_architectures(&filter);
  add(&filter, LOAD(offsetof(struct seccomp_data, nr)));
  for (size_t at = 0; at < COUNT(HARMLESS); at++) allow(&filter, HARMLESS[at]);
  for (size_t at = 0; at < COUNT(MAPPING); at++) allow_without_code(&filter, MAPPING[at]);
  add(&filter, ANSWER(SECCOMP_RET_ERRNO | EPERM));
  return filter;
}

static bool forbid(int resource, rlim_t most) {
  struct rlimit limit = {most, most};
  return setrlimit(resource, &limit) == 0;
}

bool confine_process(void) {
  if (!forbid(RLIMIT_CORE, 0) || !forbid(RLIMIT_NOFILE, STANDARD_STREAMS)) return false;
  Filter filter = own_filter();
  struct sock_fprog program = {.len = filter.length, .filter = filter.steps};
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) return false;
  return syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_TSYNC, &program) == 0;
}

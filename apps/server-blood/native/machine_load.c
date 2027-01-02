#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/statvfs.h>
#include <time.h>
#include <sys/utsname.h>
#include <unistd.h>

#if defined(__APPLE__)
#include <libproc.h>
#include <mach/mach.h>
#include <sys/sysctl.h>
#include <sys/time.h>
#include <uuid/uuid.h>
#endif

static uint64_t copied(uint8_t *out, uint64_t room, const char *text) {
  uint64_t length = strlen(text);
  if (length > room) length = room;
  memcpy(out, text, length);
  return length;
}

#if defined(__APPLE__)

int32_t codevisor_machine_ticks(uint64_t *out, size_t count) {
  if (count < 2) return -1;
  host_cpu_load_info_data_t load;
  mach_msg_type_number_t fields = HOST_CPU_LOAD_INFO_COUNT;
  mach_port_t host = mach_host_self();
  kern_return_t known = host_statistics(host, HOST_CPU_LOAD_INFO, (host_info_t)&load, &fields);
  mach_port_deallocate(mach_task_self(), host);
  if (known != KERN_SUCCESS) return -1;
  out[0] = load.cpu_ticks[CPU_STATE_IDLE];
  out[1] = out[0] + load.cpu_ticks[CPU_STATE_USER] + load.cpu_ticks[CPU_STATE_SYSTEM] + load.cpu_ticks[CPU_STATE_NICE];
  return 0;
}

uint64_t codevisor_machine_model(uint8_t *out, size_t room) {
  char model[256] = {0};
  size_t length = sizeof(model) - 1;
  if (sysctlbyname("machdep.cpu.brand_string", model, &length, NULL, 0) != 0) return 0;
  return copied(out, room, model);
}

uint64_t codevisor_machine_computer(uint8_t *out, size_t room) {
  uuid_t id;
  uuid_string_t text;
  struct timespec patience = { 5, 0 };
  if (gethostuuid(id, &patience) != 0) return 0;
  uuid_unparse_upper(id, text);
  return copied(out, room, text);
}

uint64_t codevisor_machine_own_disk_bytes(void) {
  struct rusage_info_v2 spent;
  if (proc_pid_rusage(getpid(), RUSAGE_INFO_V2, (rusage_info_t *)&spent) != 0) return 0;
  return spent.ri_diskio_bytesread + spent.ri_diskio_byteswritten;
}

uint64_t codevisor_machine_memory(void) {
  uint64_t bytes = 0;
  size_t length = sizeof(bytes);
  return sysctlbyname("hw.memsize", &bytes, &length, NULL, 0) == 0 ? bytes : 0;
}

uint64_t codevisor_machine_uptime(void) {
  struct timeval started;
  size_t length = sizeof(started);
  if (sysctlbyname("kern.boottime", &started, &length, NULL, 0) != 0) return 0;
  time_t now = time(NULL);
  return now > started.tv_sec ? (uint64_t)(now - started.tv_sec) : 0;
}

#else

uint64_t codevisor_machine_computer(uint8_t *out, size_t room) {
  (void)out;
  (void)room;
  return 0;
}

int32_t codevisor_machine_ticks(uint64_t *out, size_t count) {
  if (count < 2) return -1;
  unsigned long long user, nice, system, resting, waiting = 0, hard = 0;
  FILE *file = fopen("/proc/stat", "r");
  if (file == NULL) return -1;
  int found = fscanf(file, "cpu %llu %llu %llu %llu %llu %llu", &user, &nice, &system, &resting, &waiting, &hard);
  fclose(file);
  if (found < 4) return -1;
  out[0] = resting;
  out[1] = user + nice + system + resting + hard;
  return 0;
}

uint64_t codevisor_machine_model(uint8_t *out, size_t room) {
  char line[512];
  uint64_t length = 0;
  FILE *file = fopen("/proc/cpuinfo", "r");
  if (file == NULL) return 0;
  while (length == 0 && fgets(line, sizeof(line), file) != NULL) {
    if (strncmp(line, "model name", 10) != 0) continue;
    char *value = strchr(line, ':');
    if (value != NULL) length = copied(out, room, value + 1);
  }
  fclose(file);
  return length;
}

uint64_t codevisor_machine_own_disk_bytes(void) {
  FILE *counters = fopen("/proc/self/io", "r");
  if (counters == NULL) return 0;
  char line[128];
  unsigned long long bytes = 0, total = 0;
  while (fgets(line, sizeof(line), counters) != NULL) {
    if (sscanf(line, "read_bytes: %llu", &bytes) == 1 || sscanf(line, "write_bytes: %llu", &bytes) == 1) total += bytes;
  }
  fclose(counters);
  return total;
}

uint64_t codevisor_machine_memory(void) {
  long pages = sysconf(_SC_PHYS_PAGES);
  long size = sysconf(_SC_PAGESIZE);
  return pages > 0 && size > 0 ? (uint64_t)pages * (uint64_t)size : 0;
}

uint64_t codevisor_machine_uptime(void) {
  struct timespec up;
  return clock_gettime(CLOCK_BOOTTIME, &up) == 0 ? (uint64_t)up.tv_sec : 0;
}

#endif

uint64_t codevisor_machine_release(uint8_t *out, size_t room) {
  struct utsname names;
  return uname(&names) == 0 ? copied(out, room, names.release) : 0;
}

int32_t codevisor_machine_has_listener(uint32_t port) {
  (void)port;
  return 0;
}

uint64_t codevisor_machine_cores(void) {
  long count = sysconf(_SC_NPROCESSORS_ONLN);
  return count > 0 ? (uint64_t)count : 1;
}

uint64_t codevisor_disk_total_bytes(const char *path) {
  struct statvfs disk;
  if (statvfs(path, &disk) != 0) return 0;
  return (uint64_t)disk.f_blocks * (uint64_t)disk.f_frsize;
}

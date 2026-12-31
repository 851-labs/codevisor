#include <errno.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#if defined(__APPLE__)
#include <libproc.h>
#include <sys/proc.h>
#include <sys/sysctl.h>
#else
#include <dirent.h>
#include <fcntl.h>
#include <pthread.h>
#endif

enum { MICROSECONDS = 1000000 };

static _Atomic int32_t is_leaving;

typedef struct {
  int32_t pid;
  int32_t parent;
  int32_t group;
  int32_t is_zombie;
  int64_t started_us;
} Entry;

#if defined(__APPLE__)
static struct kinfo_proc *read_kernel_table(size_t *count) {
  int query[] = {CTL_KERN, KERN_PROC, KERN_PROC_ALL};
  size_t size = 0;
  if (sysctl(query, 3, NULL, &size, NULL, 0) != 0) return NULL;
  size += size / 8 + 64 * sizeof(struct kinfo_proc);
  struct kinfo_proc *table = malloc(size);
  if (table == NULL) return NULL;
  if (sysctl(query, 3, table, &size, NULL, 0) != 0) {
    free(table);
    return NULL;
  }
  *count = size / sizeof *table;
  return table;
}

static Entry entry_of(const struct kinfo_proc *process) {
  struct timeval started = process->kp_proc.p_starttime;
  return (Entry){
      .pid = process->kp_proc.p_pid,
      .parent = process->kp_eproc.e_ppid,
      .group = process->kp_eproc.e_pgid,
      .is_zombie = process->kp_proc.p_stat == SZOMB,
      .started_us = (int64_t)started.tv_sec * MICROSECONDS + started.tv_usec,
  };
}

uint64_t codevisor_process_table(Entry *out, size_t capacity) {
  size_t count = 0;
  struct kinfo_proc *table = read_kernel_table(&count);
  if (table == NULL) return 0;
  for (size_t at = 0; at < count && at < capacity; at++) out[at] = entry_of(&table[at]);
  free(table);
  return count;
}

uint64_t codevisor_process_folder(int32_t pid, uint8_t *out, size_t capacity) {
  struct proc_vnodepathinfo info;
  int size = proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0, &info, sizeof info);
  if (size != (int)sizeof info) return 0;
  size_t length = strnlen(info.pvi_cdir.vip_path, sizeof info.pvi_cdir.vip_path);
  if (length > capacity) return 0;
  memcpy(out, info.pvi_cdir.vip_path, length);
  return length;
}
#else
static int64_t read_boot_time(void) {
  FILE *file = fopen("/proc/stat", "re");
  if (file == NULL) return 0;
  char line[256];
  long long seconds = 0;
  while (fgets(line, sizeof line, file) != NULL) {
    if (sscanf(line, "btime %lld", &seconds) == 1) break;
  }
  fclose(file);
  return seconds;
}

static int64_t booted;
static pthread_once_t is_known = PTHREAD_ONCE_INIT;

static void learn_boot_time(void) { booted = read_boot_time(); }

static int64_t boot_time(void) {
  pthread_once(&is_known, learn_boot_time);
  return booted;
}

static int read_entry(const char *pid, Entry *entry) {
  char path[64];
  char text[1024];
  snprintf(path, sizeof path, "/proc/%s/stat", pid);
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  if (fd == -1) return 0;
  ssize_t length = read(fd, text, sizeof text - 1);
  close(fd);
  if (length <= 0) return 0;
  text[length] = 0;
  char *fields = strrchr(text, ')');
  if (fields == NULL) return 0;

  char state = 0;
  int parent = 0;
  int group = 0;
  unsigned long long ticks = 0;
  int read = sscanf(fields + 1,
                    " %c %d %d %*d %*d %*d %*u %*u %*u %*u %*u %*u %*u %*d %*d %*d %*d %*d %*d %llu",
                    &state, &parent, &group, &ticks);
  if (read != 4) return 0;
  int64_t per_second = sysconf(_SC_CLK_TCK);
  *entry = (Entry){
      .pid = atoi(pid),
      .parent = parent,
      .group = group,
      .is_zombie = state == 'Z',
      .started_us = boot_time() * MICROSECONDS + (int64_t)ticks * MICROSECONDS / per_second,
  };
  return 1;
}

uint64_t codevisor_process_table(Entry *out, size_t capacity) {
  DIR *folder = opendir("/proc");
  if (folder == NULL) return 0;
  size_t count = 0;
  struct dirent *item;
  while ((item = readdir(folder)) != NULL) {
    if (item->d_name[0] < '1' || item->d_name[0] > '9') continue;
    Entry entry;
    if (!read_entry(item->d_name, &entry)) continue;
    if (count < capacity) out[count] = entry;
    count++;
  }
  closedir(folder);
  return count;
}

uint64_t codevisor_process_folder(int32_t pid, uint8_t *out, size_t capacity) {
  char path[64];
  snprintf(path, sizeof path, "/proc/%d/cwd", (int)pid);
  ssize_t length = readlink(path, (char *)out, capacity);
  return length < 0 ? 0 : (uint64_t)length;
}
#endif

uint64_t codevisor_process_started(int64_t started_us, uint8_t *out, size_t capacity) {
  static const char *days[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
  static const char *months[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                 "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
  time_t seconds = (time_t)(started_us / MICROSECONDS);
  struct tm local;
  if (localtime_r(&seconds, &local) == NULL) return 0;
  int length = snprintf((char *)out, capacity, "%s %s %d %02d:%02d:%02d %d", days[local.tm_wday],
                        months[local.tm_mon], local.tm_mday, local.tm_hour, local.tm_min, local.tm_sec,
                        local.tm_year + 1900);
  return length < 0 || (size_t)length >= capacity ? 0 : (uint64_t)length;
}

int32_t codevisor_process_leave(void) {
  atomic_store(&is_leaving, 1);
  return 0;
}

int32_t codevisor_process_is_leaving(void) { return atomic_load(&is_leaving); }

int32_t codevisor_process_own(void) { return (int32_t)getpid(); }

int32_t codevisor_process_enter(const char *path) { return chdir(path) == 0 ? 0 : errno; }

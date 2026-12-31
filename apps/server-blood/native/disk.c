#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/stat.h>
#include <sys/statvfs.h>

#if defined(__APPLE__)
#include <copyfile.h>
#endif

uint64_t codevisor_disk_free_bytes(const char *path) {
  struct statvfs disk;
  if (statvfs(path, &disk) != 0) return 0;
  return (uint64_t)disk.f_bavail * (uint64_t)disk.f_frsize;
}

uint64_t codevisor_disk_inode(const char *path) {
  struct stat item;
  if (stat(path, &item) != 0) return 0;
  return (uint64_t)item.st_ino;
}

int32_t codevisor_disk_copy_whole_file(const char *from, const char *to) {
#if defined(__APPLE__)
  return copyfile(from, to, NULL, COPYFILE_ALL) == 0 ? 0 : errno;
#else
  return ENOSYS;
#endif
}

int32_t codevisor_disk_item_access(const char *path, uint32_t *found, uint64_t room) {
  struct stat item;
  if (room < 3) return EINVAL;
  if (lstat(path, &item) != 0) return errno;
  found[0] = (uint32_t)item.st_uid;
  found[1] = (uint32_t)(item.st_mode & 07777);
  found[2] = (uint32_t)(item.st_mode & S_IFMT);
  return 0;
}

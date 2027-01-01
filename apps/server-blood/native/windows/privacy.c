#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <aclapi.h>
#include <stdint.h>
#include <errno.h>
#include <stdlib.h>

typedef struct {
  TOKEN_USER *user;
  SECURITY_DESCRIPTOR descriptor;
  SECURITY_ATTRIBUTES attributes;
  PACL acl;
} Privacy;

extern uint32_t codevisor_account_id(void);

TOKEN_USER *codevisor_current_user(void) {
  HANDLE token;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return NULL;
  DWORD size = 0;
  GetTokenInformation(token, TokenUser, NULL, 0, &size);
  TOKEN_USER *user = malloc(size);
  if (user && !GetTokenInformation(token, TokenUser, user, size, &size)) {
    free(user);
    user = NULL;
  }
  CloseHandle(token);
  return user;
}

static void release_privacy(Privacy *privacy) {
  free(privacy->user);
  free(privacy->acl);
}

static BOOL owner_only(Privacy *privacy, BOOL directory) {
  privacy->user = codevisor_current_user();
  if (!privacy->user) return FALSE;
  PSID owner = privacy->user->User.Sid;
  DWORD size = sizeof(ACL) + sizeof(ACCESS_ALLOWED_ACE) + GetLengthSid(owner);
  privacy->acl = malloc(size);
  DWORD flags = directory ? OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE : 0;
  if (!privacy->acl || !InitializeAcl(privacy->acl, size, ACL_REVISION) ||
      !AddAccessAllowedAceEx(privacy->acl, ACL_REVISION, flags, FILE_ALL_ACCESS, owner) ||
      !InitializeSecurityDescriptor(&privacy->descriptor, SECURITY_DESCRIPTOR_REVISION) ||
      !SetSecurityDescriptorOwner(&privacy->descriptor, owner, FALSE) ||
      !SetSecurityDescriptorDacl(&privacy->descriptor, TRUE, privacy->acl, FALSE) ||
      !SetSecurityDescriptorControl(&privacy->descriptor, SE_DACL_PROTECTED, SE_DACL_PROTECTED)) return FALSE;
  privacy->attributes.nLength = sizeof(SECURITY_ATTRIBUTES);
  privacy->attributes.lpSecurityDescriptor = &privacy->descriptor;
  return TRUE;
}

static BOOL protected_item(HANDLE file, PSID owner) {
  PSID actual = NULL;
  PACL acl = NULL;
  PSECURITY_DESCRIPTOR descriptor = NULL;
  if (GetSecurityInfo(file, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                      &actual, NULL, &acl, NULL, &descriptor) != ERROR_SUCCESS) return FALSE;
  ACCESS_ALLOWED_ACE *ace = NULL;
  BOOL ok = actual && EqualSid(actual, owner) && acl && acl->AceCount == 1 &&
      GetAce(acl, 0, (void **)&ace) && ace->Header.AceType == ACCESS_ALLOWED_ACE_TYPE &&
      EqualSid(&ace->SidStart, owner) && (ace->Mask & FILE_ALL_ACCESS) == FILE_ALL_ACCESS;
  LocalFree(descriptor);
  return ok;
}

int32_t codevisor_disk_private_file(const WCHAR *path, size_t units, const BYTE *bytes, size_t length) {
  if (!units || path[units - 1]) return -1;
  Privacy privacy = {0};
  int32_t result = -1;
  if (!owner_only(&privacy, FALSE)) goto finished;
  HANDLE file = CreateFileW(path, GENERIC_WRITE | READ_CONTROL | DELETE, 0, &privacy.attributes,
                            CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
  if (file == INVALID_HANDLE_VALUE) goto finished;
  if (protected_item(file, privacy.user->User.Sid)) {
    size_t offset = 0;
    while (offset < length) {
      DWORD written;
      DWORD amount = length - offset > 65536 ? 65536 : (DWORD)(length - offset);
      if (!WriteFile(file, bytes + offset, amount, &written, NULL) || !written) break;
      offset += written;
    }
    if (offset == length) result = 0;
  }
  if (result != 0) {
    FILE_DISPOSITION_INFO discard = {TRUE};
    SetFileInformationByHandle(file, FileDispositionInfo, &discard, sizeof(discard));
  }
  if (!CloseHandle(file)) result = -1;
finished:
  release_privacy(&privacy);
  return result;
}

static HANDLE open_item(const WCHAR *path, DWORD rights) {
  return CreateFileW(path, FILE_READ_ATTRIBUTES | READ_CONTROL | rights,
                     FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING,
                     FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
}

int32_t codevisor_disk_protect(const WCHAR *path, size_t units, int32_t directory) {
  if (!units || path[units - 1]) return -1;
  BOOL create = directory == 1;
  if (directory == -1) {
    DWORD attributes = GetFileAttributesW(path);
    if (attributes == INVALID_FILE_ATTRIBUTES) return -1;
    directory = (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
  }
  Privacy privacy = {0};
  int32_t result = -1;
  if (!owner_only(&privacy, directory)) goto finished;
  if (create && !CreateDirectoryW(path, &privacy.attributes) && GetLastError() != ERROR_ALREADY_EXISTS) goto finished;
  HANDLE file = open_item(path, WRITE_DAC);
  if (file == INVALID_HANDLE_VALUE) goto finished;
  BY_HANDLE_FILE_INFORMATION info;
  PSECURITY_DESCRIPTOR descriptor = NULL;
  PSID owner = NULL;
  if (GetFileInformationByHandle(file, &info) && !(info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) &&
      !!(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == directory &&
      (directory || info.nNumberOfLinks == 1) &&
      GetSecurityInfo(file, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION, &owner, NULL, NULL, NULL, &descriptor) == ERROR_SUCCESS &&
      owner && EqualSid(owner, privacy.user->User.Sid) &&
      SetSecurityInfo(file, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                      NULL, NULL, privacy.acl, NULL) == ERROR_SUCCESS && protected_item(file, owner)) result = 0;
  if (descriptor) LocalFree(descriptor);
  CloseHandle(file);
finished:
  release_privacy(&privacy);
  return result;
}

extern wchar_t *codevisor_wide_path(const char *path);

int32_t codevisor_disk_item_access(const char *path, uint32_t *found, size_t room) {
  if (room < 3) return EINVAL;
  wchar_t *wide = codevisor_wide_path(path);
  if (!wide) return EINVAL;
  HANDLE file = open_item(wide, 0);
  DWORD error = GetLastError();
  free(wide);
  if (file == INVALID_HANDLE_VALUE) return error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND ? ENOENT : EACCES;
  int32_t result = EACCES;
  BY_HANDLE_FILE_INFORMATION info;
  PSECURITY_DESCRIPTOR descriptor = NULL;
  PSID owner = NULL;
  TOKEN_USER *user = codevisor_current_user();
  if (user && GetFileInformationByHandle(file, &info) && !(info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) &&
      GetSecurityInfo(file, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION, &owner, NULL, NULL, NULL, &descriptor) == ERROR_SUCCESS &&
      owner && EqualSid(owner, user->User.Sid)) {
    BOOL folder = (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
    found[0] = codevisor_account_id();
    found[1] = protected_item(file, owner) ? (folder ? 0700 : 0600) : (folder ? 0777 : 0666);
    found[2] = folder ? 0040000 : 0100000;
    result = 0;
  }
  if (descriptor) LocalFree(descriptor);
  free(user);
  CloseHandle(file);
  return result;
}

uint32_t codevisor_disk_replace_through(const WCHAR *from, size_t source, const WCHAR *to, size_t target) {
  if (!source || !target || from[source - 1] || to[target - 1]) return ERROR_INVALID_PARAMETER;
  return MoveFileExW(from, to, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) ? 0 : GetLastError();
}

HANDLE codevisor_private_pipe(const WCHAR *name) {
  Privacy privacy = {0};
  HANDLE pipe = INVALID_HANDLE_VALUE;
  if (owner_only(&privacy, FALSE)) {
    pipe = CreateNamedPipeW(name, PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                            PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
                            1, 16384, 16384, 5000, &privacy.attributes);
  }
  release_privacy(&privacy);
  return pipe;
}

HANDLE codevisor_connect_private_pipe(const WCHAR *name) {
  TOKEN_USER *user = codevisor_current_user();
  if (!user) return INVALID_HANDLE_VALUE;
  HANDLE pipe = CreateFileW(name, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING,
                            SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS, NULL);
  if (pipe != INVALID_HANDLE_VALUE && !protected_item(pipe, user->User.Sid)) {
    CloseHandle(pipe);
    pipe = INVALID_HANDLE_VALUE;
  }
  free(user);
  return pipe;
}

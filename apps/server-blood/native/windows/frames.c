#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <dbghelp.h>
#include <stdio.h>
#include <string.h>

int wmain(int argc, wchar_t **argv) {
  if (argc != 2) return 1;
  HMODULE image = LoadLibraryExW(argv[1], NULL, DONT_RESOLVE_DLL_REFERENCES);
  if (!image) return 2;
  HANDLE process = GetCurrentProcess();
  SymSetOptions(SYMOPT_NO_PROMPTS | SYMOPT_FAIL_CRITICAL_ERRORS | SYMOPT_IGNORE_NT_SYMPATH);
  if (!SymInitialize(process, ".", FALSE)) return 3;
  DWORD64 base = SymLoadModuleExW(process, NULL, argv[1], NULL, 0, 0, NULL, 0);
  if (!base) return 4;
  ULONG size = 0;
  RUNTIME_FUNCTION *ranges = ImageDirectoryEntryToData(image, TRUE, IMAGE_DIRECTORY_ENTRY_EXCEPTION, &size);
  if (!ranges) return 5;
  SYMBOL_INFO_PACKAGE buffer = {0};
  SYMBOL_INFO *symbol = &buffer.si;
  symbol->SizeOfStruct = sizeof(SYMBOL_INFO);
  symbol->MaxNameLen = MAX_SYM_NAME;
  for (ULONG i = 0; i < size / sizeof(*ranges); i++) {
    DWORD64 address = base + ranges[i].BeginAddress;
    if (SymFromAddr(process, address, NULL, symbol) && symbol->Address == address &&
        strncmp(symbol->Name, "blood$server_server.", 20) == 0)
      printf("%lu %lu %s\n", ranges[i].BeginAddress, ranges[i].EndAddress, symbol->Name + 13);
  }
  SymCleanup(process);
  FreeLibrary(image);
  return 0;
}

#define _GNU_SOURCE
#include <elf.h>
#include <fcntl.h>
#include <stdint.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

static size_t readable(const char *name, char *out, size_t room) {
    if (!strncmp(name, "blood$", 6)) {
        name += 6;
        const char *separator = strchr(name, '_');
        if (separator && !strncmp(separator + 1, "client.", 7)) name = separator + 1;
    }
    size_t n = strcspn(name, "$");
    if (!n || n > room || n != strspn(name, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.")) return 0;
    memcpy(out, name, n);
    return n;
}
static size_t lookup(const char *data, size_t size, uint32_t pc, char *out, size_t room) {
    if (size < sizeof(Elf64_Ehdr)) return 0;
    const Elf64_Ehdr *header = (const void *)data;
    if (header->e_shentsize != sizeof(Elf64_Shdr) || header->e_shoff > size ||
        header->e_shnum > (size - header->e_shoff) / sizeof(Elf64_Shdr)) return 0;
    const Elf64_Shdr *sections = (const void *)(data + header->e_shoff);
    for (unsigned i = 0; i < header->e_shnum; i++) {
        const Elf64_Shdr *table = &sections[i];
        if (table->sh_type != SHT_SYMTAB || table->sh_link >= header->e_shnum) continue;
        const Elf64_Shdr *strings = &sections[table->sh_link];
        if (table->sh_offset > size || table->sh_size > size - table->sh_offset ||
            strings->sh_offset > size || strings->sh_size > size - strings->sh_offset) return 0;
        const Elf64_Sym *symbols = (const void *)(data + table->sh_offset);
        for (size_t j = 0; j < table->sh_size / sizeof *symbols; j++) {
            const Elf64_Sym *s = &symbols[j];
            if (ELF64_ST_TYPE(s->st_info) != STT_FUNC || pc < s->st_value || pc - s->st_value >= s->st_size ||
                s->st_name >= strings->sh_size) continue;
            const char *name = data + strings->sh_offset + s->st_name;
            if (!memchr(name, 0, strings->sh_size - s->st_name)) return 0;
            return readable(name, out, room);
        }
    }
    return 0;
}
uint64_t cv_report_symbol(uint32_t pc, char *out, size_t room) {
    int fd = open("/proc/self/exe", O_RDONLY | O_CLOEXEC);
    if (fd < 0) return 0;
    struct stat status;
    size_t size = fstat(fd, &status) == 0 ? status.st_size : 0;
    void *data = mmap(NULL, size, PROT_READ, MAP_PRIVATE, fd, 0);
    close(fd);
    if (data == MAP_FAILED) return 0;
    size_t n = lookup(data, size, pc, out, room);
    munmap(data, size);
    return n;
}

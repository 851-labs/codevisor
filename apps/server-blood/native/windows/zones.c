#include <stdint.h>
#include <string.h>

typedef struct {
  const char *name;
  size_t length;
  const unsigned char *data;
} Zone;

static const Zone zones[] = {
#include "zones.inc"
};

uint64_t codevisor_zone_data(const char *name, size_t length, unsigned char *bytes, size_t capacity) {
  size_t start = 0, end = sizeof(zones) / sizeof(zones[0]);
  while (start < end) {
    size_t middle = start + (end - start) / 2;
    const Zone *zone = &zones[middle];
    size_t size = strlen(zone->name);
    int order = memcmp(name, zone->name, length < size ? length : size);
    if (order == 0 && length == size) {
      if (capacity >= zone->length) memcpy(bytes, zone->data, zone->length);
      return zone->length;
    }
    if (order < 0 || (order == 0 && length < size)) end = middle;
    else start = middle + 1;
  }
  return 0;
}

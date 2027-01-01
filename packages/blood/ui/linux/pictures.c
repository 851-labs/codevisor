// Named pictures (../picture.blood): `View.picture` asks for each one in every frame, a thread decodes it, and the next
// frames draw it as an image. picture_files.c decodes them.
#define _GNU_SOURCE
#include "canvas.h"
#include "pictures.h"
#include "../ui_clips.h"
#include <pthread.h>
#include "../ui_picture_cache.inc"

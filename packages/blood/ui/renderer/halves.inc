// The 16-bit floats of instances, read and written without the functions of a compiler's runtime, which Windows lacks.

static float half_to_float(uint16_t h) {
    uint32_t sign = (uint32_t)(h & 0x8000u) << 16, exponent = h >> 10 & 31u, part = h & 1023u, bits;
    if (exponent == 31u) bits = sign | 0x7F800000u | part << 13;
    else if (exponent) bits = sign | (exponent + 112u) << 23 | part << 13;
    else {
        float small = (float)part * 0x1p-24f;
        return sign ? -small : small;
    }
    float f;
    memcpy(&f, &bits, 4u);
    return f;
}

static float half_at(const blood_f16x4 *v, uint32_t i) {
    uint16_t bits[4];
    memcpy(bits, v, sizeof(bits));
    return half_to_float(bits[i]);
}

static float half_pair_at(const blood_f16x2 *v, uint32_t i) {
    uint16_t bits[2];
    memcpy(bits, v, sizeof(bits));
    return half_to_float(bits[i]);
}

// For numbers from 0 to 1.
static uint16_t part_to_half(float f) {
    uint32_t bits;
    memcpy(&bits, &f, 4u);
    return f < 0x1p-14f ? 0u : (uint16_t)((bits >> 13) - (112u << 10));
}

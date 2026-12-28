#include "../desktop/syntax/syntax.cpp"

extern "C" uint64_t codevisor_prepare_syntax(uint64_t fence, const uint8_t *name, uint64_t length) {
  if (fence > 1) return 0;
  try {
    const auto *language = fence ? cvsyntax::from_fence(name, length) : cvsyntax::from_file(name, length);
    if (!language) return 0;
    cvsyntax::grammar(*language);
    return 1;
  } catch (...) {
    return 0;
  }
}

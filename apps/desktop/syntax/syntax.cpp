#include "syntax.h"
#include "query.hpp"
extern "C" {
#include <CodeHighlighterGrammars.h>
}

#include <algorithm>
#include <array>
#include <chrono>
#include <cstddef>
#include <iterator>
#include <mutex>
#include <queue>
#include <stdexcept>
#include <tuple>

namespace cvsyntax {
namespace {

using Text = std::string_view;
using Clock = std::chrono::steady_clock;

struct Color {
  uint32_t light, dark;
};

struct Entry {
  Text capture;
  Color color;
};

struct Language {
  Text name;
  const TSLanguage *(*parser)();
  Text highlights, locals, injections;
  const Entry *colors;
  size_t count;

  Color color(Text capture) const {
    if (!count) return {};
    auto last = colors + count;
    auto found = std::lower_bound(colors, last, capture,
                                 [](auto entry, Text target) { return entry.capture < target; });
    return found != last && found->capture == capture ? found->color : Color{};
  }
};

#include "syntax-assets.hpp"

struct Alias {
  Text key, name;
};

const Language *resolve(Text name, bool file) {
  constexpr Alias extensions[] = {
      {"sh", "bash"}, {"bash", "bash"}, {"zsh", "bash"}, {"c", "c"}, {"h", "c"},
      {"cpp", "cpp"}, {"cc", "cpp"}, {"cxx", "cpp"}, {"hh", "cpp"}, {"hpp", "cpp"},
      {"css", "css"}, {"diff", "diff"}, {"patch", "diff"}, {"go", "go"},
      {"html", "html"}, {"htm", "html"}, {"java", "java"},
      {"js", "javascript"}, {"mjs", "javascript"}, {"cjs", "javascript"},
      {"json", "json"}, {"jsonc", "json"}, {"jsx", "jsx"}, {"kt", "kotlin"}, {"kts", "kotlin"},
      {"md", "markdown"}, {"markdown", "markdown"}, {"py", "python"}, {"rb", "ruby"},
      {"rs", "rust"}, {"sql", "sql"}, {"swift", "swift"}, {"toml", "toml"}, {"tsx", "tsx"},
      {"ts", "typescript"}, {"mts", "typescript"}, {"cts", "typescript"},
      {"yml", "yaml"}, {"yaml", "yaml"},
  };
  constexpr Alias aliases[] = {
      {"shell", "bash"}, {"c++", "cpp"}, {"golang", "go"}, {"js", "javascript"},
      {"mjs", "javascript"}, {"cjs", "javascript"}, {"ts", "typescript"},
      {"mts", "typescript"}, {"cts", "typescript"}, {"py", "python"},
      {"rb", "ruby"}, {"kt", "kotlin"}, {"md", "markdown"}, {"sh", "bash"},
      {"zsh", "bash"}, {"yml", "yaml"}, {"jsonc", "json"}, {"patch", "diff"},
  };
  if (file) {
    name.remove_prefix(name.find_last_of("/\\") + 1);
    if (name == ".bashrc" || name == ".bash_profile" || name == ".zshrc") name = "file.sh";
    auto dot = name.rfind('.');
    if (dot == Text::npos || !dot) return nullptr;
    name.remove_prefix(dot + 1);
  } else {
    constexpr auto space = " \t\n\r";
    auto begin = name.find_first_not_of(space);
    if (begin == Text::npos) return nullptr;
    name = name.substr(begin, name.find_last_not_of(space) + 1 - begin);
  }
  if (name.empty() || name.size() > 32) return nullptr;
  char lower[32];
  std::transform(name.begin(), name.end(), lower, [](char c) -> char {
    return c >= 'A' && c <= 'Z' ? c + ('a' - 'A') : c;
  });
  name = Text(lower, name.size());
  if (file) {
    auto entry = std::find_if(std::begin(extensions), std::end(extensions),
                              [name](auto item) { return item.key == name; });
    if (entry == std::end(extensions)) return nullptr;
    name = entry->name;
  } else {
    for (const auto &entry : aliases) {
      if (entry.key == name) name = entry.name;
    }
  }
  for (const auto &language : languages) {
    if (language.name == name) return &language;
  }
  return nullptr;
}

const Language *from_file(const uint8_t *name, uint64_t length) {
  if (!name || !length || length > 4096) return nullptr;
  return resolve({reinterpret_cast<const char *>(name), size_t(length)}, true);
}

const Language *from_fence(const uint8_t *info, uint64_t length) {
  if (!info || !length || length > 4096) return nullptr;
  Text label{reinterpret_cast<const char *>(info), size_t(length)};
  constexpr auto spaces = " \t\r\n\f\v";
  auto start = label.find_first_not_of(spaces);
  if (start == Text::npos) return nullptr;
  label.remove_prefix(start);
  auto language = resolve(label.substr(0, label.find_first_of(spaces)), false);
  return language && language->name != "markdown_inline" ? language : nullptr;
}

struct Grammar {
  const TSLanguage *language;
  Query highlights, locals, injections;

  explicit Grammar(const Language &spec)
      : language(spec.parser()), highlights(language, spec.highlights),
        locals(language, spec.locals), injections(language, spec.injections) {}
};

const Grammar &grammar(const Language &language) {
  struct Slot {
    std::once_flag once;
    std::unique_ptr<Grammar> value;
  };
  static Slot cache[std::size(languages)];
  auto &slot = cache[&language - languages];
  std::call_once(slot.once, [&] { slot.value = std::make_unique<Grammar>(language); });
  return *slot.value;
}

struct Input {
  Text text;
  Clock::time_point deadline;

  static const char *read(void *payload, uint32_t index, TSPoint, uint32_t *length) {
    auto text = static_cast<Input *>(payload)->text;
    if (index >= text.size()) {
      *length = 0;
      return nullptr;
    }
    *length = static_cast<uint32_t>(text.size() - index);
    return text.data() + index;
  }

  static bool expired(TSParseState *state) {
    return Clock::now() >= static_cast<Input *>(state->payload)->deadline;
  }
};

struct Span {
  uint32_t start, end, length;
  int priority;
  uint32_t specificity, pattern, sequence;
  Color color;

  bool operator<(const Span &other) const {
    auto rank = [](const Span &s) {
      return std::make_tuple(s.priority, -int64_t(s.length), s.specificity, s.pattern, s.sequence);
    };
    return rank(*this) < rank(other);
  }
};

class Highlighter {
public:
  void collect(const Language &language, Text text, uint32_t base = 0, int depth = 0) {
    if (text.empty()) return;
    if (++regions > 4096 || text.size() > remaining || Clock::now() >= deadline)
      throw std::runtime_error("Syntax limit");
    remaining -= text.size();
    auto &rules = grammar(language);
    std::unique_ptr<TSParser, decltype(&ts_parser_delete)> parser(ts_parser_new(), ts_parser_delete);
    if (!parser || !ts_parser_set_language(parser.get(), rules.language))
      throw std::runtime_error("Unsupported syntax");
    Input input{text, deadline};
    auto tree = ts_parser_parse_with_options(parser.get(), nullptr,
        {&input, Input::read, TSInputEncodingUTF8, nullptr}, {&input, Input::expired});
    if (!tree) throw std::runtime_error("Incomplete syntax tree");
    std::unique_ptr<TSTree, decltype(&ts_tree_delete)> owned(tree, ts_tree_delete);
    TSNode root = ts_tree_root_node(tree);
    auto locals = rules.locals.locals(root, text, deadline);
    rules.highlights.visit(root, text, locals, deadline, [&](const Match &match) {
      for (const auto &capture : match.captures) {
        auto name = capture.name;
        if (name.empty() || name.front() == '_' || name == "spell" || name == "nospell" ||
            capture.end <= capture.start || capture.end > text.size()) continue;
        if (spans.size() >= 262144 || ((spans.size() & 1023) == 0 && Clock::now() >= deadline))
          throw std::runtime_error("Syntax span limit");
        int priority = depth * 1000000 + std::clamp(match.priority, -100000, 100000) * 1000;
        auto specificity = static_cast<uint32_t>(std::count(name.begin(), name.end(), '.'));
        spans.push_back({base + capture.start, base + capture.end, capture.end - capture.start, priority, specificity,
                         match.pattern, static_cast<uint32_t>(spans.size()), language.color(name)});
      }
    });
    if (depth == 6 || rules.injections.empty()) return;
    rules.injections.visit(root, text, {}, deadline, [&](const Match &match) {
      Text name = match.language;
      for (const auto &capture : match.captures) {
        if (capture.name == "injection.language" && capture.start < capture.end && capture.end <= text.size()) {
          name = text.substr(capture.start, capture.end - capture.start);
          break;
        }
      }
      auto nested = resolve(name, false);
      if (!nested) return;
      for (const auto &capture : match.captures) {
        if (capture.name != "injection.content" || capture.start >= capture.end ||
            capture.end > text.size()) continue;
        auto part = text.substr(capture.start, capture.end - capture.start);
        if (part.size() == text.size() && nested == &language) continue;
        collect(*nested, part, base + capture.start, depth + 1);
      }
    });
  }

  size_t write(Text source, uint32_t *out, size_t capacity) {
    if (std::any_of(source.begin(), source.end(), [](uint8_t b) { return b >= 0x80; })) {
      std::vector<uint32_t> utf16;
      utf16.reserve(source.size() + 1);
      utf16.push_back(0);
      for (uint8_t byte : source) {
        auto units = (byte & 0xc0) == 0x80 ? 0u : byte >= 0xf0 ? 2u : 1u;
        utf16.push_back(utf16.back() + units);
      }
      for (auto &span : spans) span.length = utf16[span.end] - utf16[span.start];
    }
    std::sort(spans.begin(), spans.end(), [](auto &a, auto &b) { return a.start < b.start; });
    std::priority_queue<Span> active;
    size_t count = 0;
    uint32_t position = 0;
    auto next = spans.begin();
    while (next != spans.end() || !active.empty()) {
      if (active.empty()) position = next->start;
      while (next != spans.end() && next->start <= position) active.push(*next++);
      while (!active.empty() && active.top().end <= position) active.pop();
      if (active.empty()) continue;
      const auto &top = active.top();
      auto end = next == spans.end() ? top.end : std::min(top.end, next->start);
      auto color = top.color;
      if (color.light || color.dark) {
        if (count && out[count-3] == position && out[count-2] == color.light && out[count-1] == color.dark) {
          out[count-3] = end;
        } else {
          if (count + 4 > capacity) throw std::runtime_error("Syntax output limit");
          out[count++] = position;
          out[count++] = end;
          out[count++] = color.light;
          out[count++] = color.dark;
        }
      }
      position = end;
    }
    return count;
  }

private:
  Clock::time_point deadline = Clock::now() + std::chrono::seconds(2);
  size_t remaining = 4 * 1024 * 1024;
  size_t regions = 0;
  std::vector<Span> spans;
};

uint64_t highlight(const Language *language, const uint8_t *source, uint64_t bytes,
                   uint32_t *out, uint64_t words) {
  if (!language || !source || !out || bytes > 512 * 1024 || words > 4 * 262144) return UINT64_MAX;
  try {
    cvsyntax::Highlighter worker;
    std::string_view text{reinterpret_cast<const char *>(source), size_t(bytes)};
    worker.collect(*language, text);
    return worker.write(text, out, size_t(words));
  } catch (...) {
    return UINT64_MAX;
  }
}

}

bool isDecimalDigit(std::string_view scalar) {
  return std::binary_search(std::begin(decimalDigits), std::end(decimalDigits), scalar);
}

}

uint64_t codevisor_syntax_supported(const uint8_t *name, uint64_t length) {
  return cvsyntax::from_file(name, length) != nullptr;
}

uint64_t codevisor_fence_supported(const uint8_t *label, uint64_t length) {
  return cvsyntax::from_fence(label, length) != nullptr;
}

uint64_t codevisor_source_ink(const uint8_t *name, uint64_t length,
                              const uint8_t *source, uint64_t bytes,
                              uint32_t *out, uint64_t words) {
  return cvsyntax::highlight(cvsyntax::from_file(name, length), source, bytes, out, words);
}

uint64_t codevisor_fence_ink(const uint8_t *label, uint64_t length,
                             const uint8_t *source, uint64_t bytes,
                             uint32_t *out, uint64_t words) {
  return cvsyntax::highlight(cvsyntax::from_fence(label, length), source, bytes, out, words);
}

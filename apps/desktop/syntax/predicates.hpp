#pragma once

#include "query.hpp"

#include <algorithm>
#include <array>
#include <charconv>
#include <cstddef>
#include <iterator>
#include <limits>
#include <optional>
#include <regex>
#include <stdexcept>
#include <system_error>

namespace cvsyntax::predicates {

using std::string_view;
inline constexpr size_t regexLimit = 1'024;

inline std::optional<int64_t> integer(string_view text) {
  if (text.empty()) return {};
  if (text.front() == '+') {
    text.remove_prefix(1);
    if (text.empty() || text.front() == '-') return {};
  }
  int64_t value;
  auto end = text.data() + text.size();
  auto result = std::from_chars(text.data(), end, value);
  if (result.ec != std::errc{} || result.ptr != end) return {};
  return value;
}

struct Argument {
  string_view literal = "";
  std::optional<uint32_t> capture{};
};

struct Candidate {
  const TSQueryMatch &raw;
  string_view source;

  string_view text(uint32_t index) const {
    auto node = raw.captures[index].node;
    auto start = ts_node_start_byte(node);
    return source.substr(start, ts_node_end_byte(node) - start);
  }

  string_view first(const Argument &arg) const {
    if (!arg.capture) return arg.literal;
    for (uint32_t i = 0; i < raw.capture_count; ++i) {
      if (raw.captures[i].index == *arg.capture) return text(i);
    }
    return "";
  }

  bool isLocal(const Locals &locals) const {
    for (uint32_t i = 0; i < raw.capture_count; ++i) {
      if (locals.count(ts_node_start_byte(raw.captures[i].node))) return true;
    }
    return false;
  }
};

inline bool upper(char c) {
  return c >= 'A' && c <= 'Z';
}

inline bool upperOrUnderscore(char c) {
  return upper(c) || c == '_';
}

inline bool constant(string_view value) {
  while (!value.empty()) {
    auto c = value.front();
    if (upperOrUnderscore(c) || (c >= '0' && c <= '9')) {
      value.remove_prefix(1);
      continue;
    }
    auto first = static_cast<unsigned char>(c);
    if (first < 0xc2) return false;
    size_t length = first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4;
    if (length > value.size() || !isDecimalDigit(value.substr(0, length))) return false;
    value.remove_prefix(length);
  }
  return true;
}

inline bool documentation(string_view value) {
  if (value.size() < 6 || value.substr(0, 3) != "/**" || value[3] == '*') return false;
  if (value.substr(value.size() - 2) != "*/") return false;
  return value.find_first_of("\r\n", 4) == string_view::npos &&
         value.find("\xc2\x85", 4) == string_view::npos &&
         value.find("\xe2\x80\xa8", 4) == string_view::npos &&
         value.find("\xe2\x80\xa9", 4) == string_view::npos;
}

using Matcher = bool (*)(string_view);

inline Matcher linearMatcher(string_view pattern) {
  if (pattern == "^[A-Z]") {
    return [](string_view s) { return !s.empty() && upper(s.front()); };
  }
  if (pattern == "^[A-Z][A-Z_]*$") {
    return [](string_view s) {
      return !s.empty() && upper(s.front()) && std::all_of(s.begin(), s.end(), upperOrUnderscore);
    };
  }
  if (pattern == R"(^[A-Z][A-Z\d_]*$)") {
    return [](string_view s) { return !s.empty() && upper(s.front()) && constant(s); };
  }
  if (pattern == R"(^[A-Z\d_]+$)") {
    return [](string_view s) { return !s.empty() && constant(s); };
  }
  if (pattern == R"(^[A-Z_][A-Z\d_]+$)") {
    return [](string_view s) { return s.size() > 1 && upperOrUnderscore(s.front()) && constant(s); };
  }
  if (pattern == R"(^_*[A-Z][A-Z\d_]+$)") {
    return [](string_view s) {
      auto first = s.find_first_not_of('_');
      return first != string_view::npos && s.size() - first > 1 && upper(s[first]) && constant(s.substr(first));
    };
  }
  if (pattern == "^[a-z][^.]*$") {
    return [](string_view s) {
      return !s.empty() && s.front() >= 'a' && s.front() <= 'z' && s.find('.') == string_view::npos;
    };
  }
  if (pattern == "^/[*][*][^*].*[*]/$") return documentation;
  return nullptr;
}

struct Number {
  Argument arg;
  std::optional<int64_t> literal;

  explicit Number(Argument value) : arg(value), literal(integer(value.literal)) {}

  std::optional<int64_t> get(const Candidate &candidate) const {
    if (arg.capture) return integer(candidate.first(arg));
    return literal;
  }
};

struct Comparison {
  Argument left;
  bool any;
  bool negate;
  Matcher linear = nullptr;
  std::optional<std::regex> expression;
  std::unordered_set<string_view> literals;
  std::unordered_set<uint32_t> captures;

  Comparison(string_view name, const std::vector<Argument> &args)
      : left(args.front()), any(name.substr(0, 4) == "any-" && name != "any-of?"),
        negate(name.find("not-") != string_view::npos) {
    if (name.find("match?") != string_view::npos && !args.back().capture) {
      compileRegex(args.back().literal);
      return;
    }
    for (size_t i = 1; i < args.size(); ++i) {
      if (args[i].capture) captures.insert(*args[i].capture);
      else literals.insert(args[i].literal);
    }
  }

  void compileRegex(string_view pattern) {
    linear = linearMatcher(pattern);
    if (linear || compileAlternatives(pattern)) return;
    try {
      expression.emplace(pattern.begin(), pattern.end(), std::regex::ECMAScript | std::regex::optimize);
    } catch (const std::regex_error &) {
      throw std::runtime_error("Invalid query regular expression");
    }
  }

  bool compileAlternatives(string_view pattern) {
    if (pattern.size() < 4 || pattern.substr(0, 2) != "^(" || pattern.substr(pattern.size() - 2) != ")$")
      return false;
    auto words = pattern.substr(2, pattern.size() - 4);
    constexpr string_view alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_|";
    if (words.find_first_not_of(alphabet) != string_view::npos) return false;
    for (;;) {
      auto split = words.find('|');
      literals.insert(words.substr(0, split));
      if (split == string_view::npos) return true;
      words.remove_prefix(split + 1);
    }
  }

  bool regexMatches(string_view value) const {
    auto flags = std::regex_constants::match_default;
    if (value.size() > regexLimit) {
      value = value.substr(0, regexLimit);
      flags |= std::regex_constants::match_not_eol | std::regex_constants::match_not_eow;
    }
    try {
      return std::regex_search(value.begin(), value.end(), *expression, flags);
    } catch (const std::regex_error &) {
      throw std::runtime_error("Query regular expression failed");
    }
  }

  bool accepts(const Candidate &candidate) const {
    if (linear) return compare(candidate, linear);
    if (expression) return compare(candidate, [&](string_view value) { return regexMatches(value); });
    if (captures.empty()) return compare(candidate, [&](string_view value) { return literals.count(value) > 0; });

    std::unordered_set<string_view> values;
    for (uint32_t i = 0; i < candidate.raw.capture_count; ++i) {
      if (captures.count(candidate.raw.captures[i].index)) values.insert(candidate.text(i));
    }
    return compare(candidate, [&](string_view value) { return literals.count(value) || values.count(value); });
  }

  template <typename Test>
  bool compare(const Candidate &candidate, Test matches) const {
    if (!left.capture) return matches(left.literal) != negate;
    bool seen = false;
    for (uint32_t i = 0; i < candidate.raw.capture_count; ++i) {
      if (candidate.raw.captures[i].index != *left.capture) continue;
      seen = true;
      bool accepted = matches(candidate.text(i)) != negate;
      if (any && accepted) return true;
      if (!any && !accepted) return false;
    }
    return seen && !any;
  }
};

struct Lines {
  string_view source;
  std::vector<uint32_t> starts;

  uint32_t shift(uint32_t byte, int64_t rows, int64_t columns) {
    if (rows) byte = moveRows(byte, rows);
    auto size = static_cast<int64_t>(source.size());
    auto delta = std::clamp<int64_t>(columns, -int64_t(byte), size - byte);
    return static_cast<uint32_t>(byte + delta);
  }

  uint32_t moveRows(uint32_t byte, int64_t rows) {
    if (starts.empty()) {
      starts.push_back(0);
      for (uint32_t i = 0; i < source.size(); ++i) {
        if (source[i] == '\n') starts.push_back(i + 1);
      }
    }
    if (rows < 0) {
      auto index = std::lower_bound(starts.begin(), starts.end(), byte) - starts.begin();
      if (rows <= -index) return 0;
      return starts[static_cast<size_t>(index + rows)];
    }
    auto next = std::upper_bound(starts.begin(), starts.end(), byte);
    if (rows > starts.end() - next) return static_cast<uint32_t>(source.size());
    return *(next + (rows - 1));
  }
};

struct Offset {
  uint32_t id;
  std::array<Number, 4> deltas;

  explicit Offset(const std::vector<Argument> &args)
      : id(*args[0].capture), deltas{Number(args[1]), Number(args[2]), Number(args[3]), Number(args[4])} {}

  void apply(const Candidate &candidate, Lines &lines, Match &match) const {
    std::array<int64_t, 4> values;
    for (size_t i = 0; i < values.size(); ++i) {
      auto value = deltas[i].get(candidate);
      if (!value) return;
      values[i] = *value;
    }
    for (size_t i = 0; i < match.captures.size(); ++i) {
      if (candidate.raw.captures[i].index != id) continue;
      auto &capture = match.captures[i];
      capture.start = lines.shift(capture.start, values[0], values[1]);
      capture.end = std::max(capture.start, lines.shift(capture.end, values[2], values[3]));
    }
  }
};

struct Pattern {
  bool valid = true;
  std::optional<bool> local;
  Argument language;
  Argument inherits;
  Number priority{Argument{}};
  std::vector<Comparison> comparisons;
  std::vector<Offset> offsets;

  void add(string_view name, const std::vector<Argument> &args) {
    if (name == "offset!") {
      if (args.empty()) valid = false;
      if (args.size() == 5 && args[0].capture) offsets.emplace_back(args);
    } else if (name == "set!") {
      setProperty(args);
    } else if (name == "is?" || name == "is-not?") {
      bool required = name == "is?";
      if (args.empty() || args[0].literal != "local" || (local && *local != required)) valid = false;
      local = required;
    } else {
      static constexpr string_view supported[] = {
          "eq?", "not-eq?", "any-eq?", "any-not-eq?", "any-of?", "not-any-of?",
          "match?", "not-match?", "any-match?", "any-not-match?"};
      if (std::find(std::begin(supported), std::end(supported), name) == std::end(supported))
        throw std::runtime_error("Unsupported query predicate");
      if (args.size() < 2) valid = false;
      if (!args.empty()) comparisons.emplace_back(name, args);
    }
  }

  void setProperty(const std::vector<Argument> &args) {
    if (args.empty() || args.front().capture) {
      valid = false;
      return;
    }
    auto value = args.size() > 1 ? args[1] : Argument{"true"};
    auto key = args.front().literal;
    if (key == "injection.language") language = value;
    if (key == "priority") priority = Number(value);
    if (key == "local.scope-inherits") inherits = value;
  }

  bool accepts(const Candidate &candidate, const Locals &locals) const {
    if (!valid || (local && candidate.isLocal(locals) != *local)) return false;
    for (const auto &test : comparisons) {
      if (!test.accepts(candidate)) return false;
    }
    return true;
  }

  void select(const Candidate &candidate, const std::vector<string_view> &names,
              Lines &lines, Match &match) const {
    auto value = priority.get(candidate).value_or(100);
    if (value < std::numeric_limits<int>::min() || value > std::numeric_limits<int>::max()) value = 100;
    match.priority = static_cast<int>(value);
    match.inherits = candidate.first(inherits) != "false";
    match.language = candidate.first(language);
    match.pattern = candidate.raw.pattern_index;
    match.captures.clear();
    match.captures.reserve(candidate.raw.capture_count);
    for (uint32_t i = 0; i < candidate.raw.capture_count; ++i) {
      auto [node, id] = candidate.raw.captures[i];
      match.captures.push_back({names[id], node, ts_node_start_byte(node), ts_node_end_byte(node)});
    }
    for (const auto &offset : offsets) offset.apply(candidate, lines, match);
  }
};

inline Pattern compilePattern(const TSQuery *query, uint32_t index) {
  uint32_t count = 0;
  auto steps = ts_query_predicates_for_pattern(query, index, &count);
  Pattern pattern;
  string_view name;
  std::vector<Argument> args;
  for (uint32_t i = 0; i < count; ++i) {
    auto [type, id] = steps[i];
    if (type == TSQueryPredicateStepTypeDone) {
      pattern.add(name, args);
      name = {};
      args.clear();
    } else if (type == TSQueryPredicateStepTypeCapture) {
      args.push_back({{}, id});
    } else {
      uint32_t size = 0;
      auto data = ts_query_string_value_for_id(query, id, &size);
      string_view value(data, size);
      if (name.empty()) name = value;
      else args.push_back({value});
    }
  }
  return pattern;
}

}

#pragma once

#include <tree_sitter/api.h>

#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_set>
#include <vector>

namespace cvsyntax {

bool isDecimalDigit(std::string_view scalar);

using Deadline = std::chrono::steady_clock::time_point;
using Locals = std::unordered_set<uint32_t>;

struct Capture {
  std::string_view name;
  TSNode node;
  uint32_t start, end;
};

struct Match {
  uint32_t pattern;
  std::vector<Capture> captures;
  std::string language;
  int priority = 100;
  bool inherits = true;
};

class Query {
public:
  Query(const TSLanguage *language, std::string_view source);
  bool empty() const;
  void visit(TSNode root, std::string_view source, const Locals &locals, Deadline deadline,
             const std::function<void(const Match &)> &emit) const;
  Locals locals(TSNode root, std::string_view source, Deadline deadline) const;

private:
  struct Compiled;
  std::shared_ptr<const Compiled> compiled_;
};

}

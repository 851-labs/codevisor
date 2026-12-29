#include "query.hpp"
#include "predicates.hpp"

#include <cstddef>
#include <map>
#include <stdexcept>
#include <tuple>
#include <unordered_map>
#include <utility>

namespace cvsyntax {
namespace {

using std::string_view;
constexpr uint32_t pendingLimit = 65'536;
constexpr uint32_t matchLimit = 262'144;
constexpr uint32_t captureLimit = 1'048'576;
constexpr uint32_t scopeLookupLimit = 1'048'576;
constexpr uint32_t scopeDepthLimit = 1'024;

using QueryHandle = std::unique_ptr<TSQuery, decltype(&ts_query_delete)>;
using Cursor = std::unique_ptr<TSQueryCursor, decltype(&ts_query_cursor_delete)>;

QueryHandle compile(const TSLanguage *language, string_view source) {
  if (source.size() > UINT32_MAX) throw std::runtime_error("Query too large");
  uint32_t offset = 0;
  TSQueryError error = TSQueryErrorNone;
  auto query = ts_query_new(language, source.data(), static_cast<uint32_t>(source.size()), &offset, &error);
  if (!query) throw std::runtime_error("Invalid Tree-sitter query at byte " + std::to_string(offset));
  return QueryHandle(query, ts_query_delete);
}

using ScopeKey = std::tuple<uint32_t, uint32_t, string_view>;

ScopeKey scopeKey(TSNode node) {
  return {ts_node_start_byte(node), ts_node_end_byte(node), ts_node_type(node)};
}

struct Scope {
  bool inherits = true;
  std::unordered_set<string_view> definitions;
};

struct Frame {
  Scope *scope;
  size_t outer;
  uint32_t depth;
};

struct Binding {
  string_view name;
  uint32_t start;
  bool definition;
  size_t frame = 0;
};

struct TreeWalk {
  TSTreeCursor cursor;

  explicit TreeWalk(TSNode root) : cursor(ts_tree_cursor_new(root)) {}
  TreeWalk(const TreeWalk &) = delete;
  TreeWalk &operator=(const TreeWalk &) = delete;
  ~TreeWalk() { ts_tree_cursor_delete(&cursor); }
};

struct LocalIndex {
  std::map<ScopeKey, Scope> scopes;
  std::unordered_multimap<const void *, Binding> bindings;
  std::vector<Frame> frames{{nullptr, 0, 0}};
  Locals result;

  void collect(const Match &match, string_view source) {
    for (const auto &capture : match.captures) {
      if (capture.name == "local.scope") {
        scopes[scopeKey(capture.node)].inherits = match.inherits;
        continue;
      }
      bool definition = capture.name == "local.definition";
      if (!definition && capture.name != "local.reference") continue;
      auto name = source.substr(capture.start, capture.end - capture.start);
      bindings.emplace(capture.node.id, Binding{name, capture.start, definition});
      if (definition) result.insert(capture.start);
    }
  }

  void bindName(Binding &binding, size_t frame) {
    binding.frame = frame;
    if (binding.definition) frames[frame].scope->definitions.insert(binding.name);
  }

  size_t enter(TSNode node, size_t parent) {
    auto found = scopes.find(scopeKey(node));
    if (found != scopes.end()) {
      auto &scope = found->second;
      auto depth = frames[parent].depth + 1;
      if (depth > scopeDepthLimit) throw std::runtime_error("Local scope nesting limit exceeded");
      frames.push_back({&scope, scope.inherits ? parent : 0, depth});
      parent = frames.size() - 1;
    }
    auto [first, last] = bindings.equal_range(node.id);
    for (; first != last; ++first) bindName(first->second, parent);
    return parent;
  }

  void bind(TSNode root) {
    auto &global = scopes[scopeKey(root)];
    if (scopes.size() == 1) {
      frames.push_back({&global, 0, 1});
      for (auto &entry : bindings) bindName(entry.second, 1);
      return;
    }

    TreeWalk walk(root);
    std::vector<size_t> parents{0};
    for (;;) {
      auto frame = enter(ts_tree_cursor_current_node(&walk.cursor), parents.back());
      if (ts_tree_cursor_goto_first_child(&walk.cursor)) {
        parents.push_back(frame);
        continue;
      }
      while (!ts_tree_cursor_goto_next_sibling(&walk.cursor)) {
        if (!ts_tree_cursor_goto_parent(&walk.cursor)) return;
        parents.pop_back();
      }
    }
  }

  Locals resolve(TSNode root) {
    if (result.empty()) return {};
    bind(root);
    uint32_t visits = 0;
    for (const auto &entry : bindings) {
      const auto &binding = entry.second;
      if (binding.definition) continue;
      for (auto i = binding.frame; i; i = frames[i].outer) {
        if (++visits > scopeLookupLimit) throw std::runtime_error("Local scope lookup limit exceeded");
        if (frames[i].scope->definitions.count(binding.name)) {
          result.insert(binding.start);
          break;
        }
      }
    }
    return std::move(result);
  }
};

}

struct Query::Compiled {
  const TSLanguage *language;
  QueryHandle query;
  std::vector<string_view> names;
  std::vector<predicates::Pattern> patterns;

  Compiled(const TSLanguage *grammar, string_view source) : language(grammar), query(compile(grammar, source)) {
    auto captureCount = ts_query_capture_count(query.get());
    names.reserve(captureCount);
    for (uint32_t i = 0; i < captureCount; ++i) {
      uint32_t size = 0;
      auto data = ts_query_capture_name_for_id(query.get(), i, &size);
      names.emplace_back(data, size);
    }
    auto patternCount = ts_query_pattern_count(query.get());
    patterns.reserve(patternCount);
    for (uint32_t i = 0; i < patternCount; ++i) {
      patterns.push_back(predicates::compilePattern(query.get(), i));
    }
  }
};

Query::Query(const TSLanguage *language, string_view source) {
  if (!source.empty()) compiled_ = std::make_shared<Compiled>(language, source);
}

bool Query::empty() const {
  return !compiled_ || compiled_->patterns.empty();
}

void Query::visit(TSNode root, string_view source, const Locals &locals, Deadline deadline,
                  const std::function<void(const Match &)> &emit) const {
  if (empty()) return;
  if (ts_node_is_null(root) || ts_node_language(root) != compiled_->language || !emit)
    throw std::runtime_error("Invalid query input");
  if (source.size() > UINT32_MAX || ts_node_end_byte(root) > source.size())
    throw std::runtime_error("Invalid query source range");

  Cursor cursor(ts_query_cursor_new(), ts_query_cursor_delete);
  if (!cursor) throw std::runtime_error("Failed to create query cursor");
  ts_query_cursor_set_match_limit(cursor.get(), pendingLimit);
  TSQueryCursorOptions options{&deadline, [](TSQueryCursorState *state) {
    return std::chrono::steady_clock::now() >= *static_cast<Deadline *>(state->payload);
  }};
  ts_query_cursor_exec_with_options(cursor.get(), compiled_->query.get(), root, &options);

  uint32_t matches = 0;
  uint32_t remainingCaptures = captureLimit;
  predicates::Lines lines{source, {}};
  TSQueryMatch raw{};
  Match match{};
  for (;;) {
    bool found = ts_query_cursor_next_match(cursor.get(), &raw);
    if (ts_query_cursor_did_exceed_match_limit(cursor.get()))
      throw std::runtime_error("Query cursor limit exceeded");
    if (!found) {
      if (std::chrono::steady_clock::now() >= deadline) throw std::runtime_error("Syntax deadline");
      return;
    }
    if (++matches > matchLimit || raw.capture_count > remainingCaptures)
      throw std::runtime_error("Query result limit exceeded");
    remainingCaptures -= raw.capture_count;

    const auto &pattern = compiled_->patterns[raw.pattern_index];
    predicates::Candidate candidate{raw, source};
    if (!pattern.accepts(candidate, locals)) continue;
    pattern.select(candidate, compiled_->names, lines, match);
    emit(match);
  }
}

Locals Query::locals(TSNode root, string_view source, Deadline deadline) const {
  if (empty()) return {};
  LocalIndex index;
  visit(root, source, {}, deadline, [&](const Match &match) { index.collect(match, source); });
  return index.resolve(root);
}

}

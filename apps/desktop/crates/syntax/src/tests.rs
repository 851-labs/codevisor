use super::*;

fn painted(name: &str, source: &str) -> Vec<Span> {
    let spans = highlight(name, source).unwrap_or_else(|| panic!("missing syntax for {name}"));
    assert!(!spans.is_empty(), "{name}");
    assert!(
        spans
            .iter()
            .all(|s| !s.range.is_empty() && source.get(s.range.clone()).is_some())
    );
    for pair in spans.windows(2) {
        let (left, right) = (&pair[0], &pair[1]);
        assert!(left.range.end <= right.range.start);
        if left.range.end == right.range.start {
            assert_ne!((left.light, left.dark), (right.light, right.dark));
        }
    }
    spans
}

fn paint(spans: &[Span], source: &str, token: &str) -> (u32, u32) {
    let start = source.find(token).unwrap();
    spans
        .iter()
        .find(|s| s.range.contains(&start))
        .map_or((0, 0), |s| (s.light, s.dark))
}

#[test]
fn every_bundled_language_can_parse_its_own_queries() {
    for (name, source) in [
        (".bashrc", "if true; then echo ok; fi"),
        ("hello.c", "int main(void) { return 0; }"),
        ("widget.hpp", "class Widget { public: void run(); };"),
        ("Base.css", ".card { color: red; }"),
        ("a.patch", "+let added = true\n"),
        ("count.go", "func count() { return }"),
        ("Home.htm", "<button disabled>Go</button>"),
        ("Main.java", "class Main { static void run() {} }"),
        ("index.js", "const answer = () => 42"),
        ("tsconfig.jsonc", r#"{"answer": 42}"#),
        ("Button.jsx", r#"const view = <Button title="Go" />"#),
        ("Count.kt", "fun main() = println(42)"),
        ("README.md", "# Heading\n"),
        ("app.py", "def main():\n    return 42"),
        ("app.rb", "def main\n  42\nend"),
        ("src/main.rs", "fn main() { let value = 42; }"),
        ("query.sql", "SELECT value FROM records WHERE id = 42"),
        ("App.SWIFT", "func main() -> Int { 42 }"),
        ("Cargo.toml", "enabled = true"),
        ("View.tsx", "const view: ReactNode = <Button />"),
        ("app.ts", "const count: number = 42"),
        ("config.yml", "version: 42\n"),
    ] {
        painted(name, source);
    }
    assert!(NOTICES.contains("tree-sitter"));
}

#[test]
fn resolves_extension_aliases_and_rejects_unrelated_documents() {
    for name in [
        "C:\\Repo\\tree.MTS",
        "脚本.mjs",
        "shell/.zshrc",
        ".bash_profile",
        "my.file.CXX",
        "notes.markdown",
        ".config.yml",
        "setup.kts",
        "a.zsh",
        "a.H",
        "a.cpp",
        "a.hh",
        "a.cc",
        "a.cjs",
        "a.ts",
        "a.cts",
        "a.html",
        "a.diff",
        "a.yaml",
        "a.sh",
        "a.bash",
        "a.json",
    ] {
        assert!(supports(name), "{name}");
    }
    for name in [
        "app",
        "",
        "data.csv",
        ".swift",
        "index.js.txt",
        "a.markdown_inline",
        "a.js/",
        "a.swift\0",
    ] {
        assert!(!supports(name), "{name}");
        assert_eq!(highlight(name, "let x = 1"), None);
    }
    assert_eq!(highlight("empty.go", ""), Some(Vec::new()));
    assert_eq!(highlight("huge.rs", &"x".repeat(MAX_BYTES + 1)), None);
    assert!(!supports(&format!("{}.ts", "a".repeat(4096))));
}

#[test]
fn embedded_languages_follow_themes_across_unicode_and_crlf() {
    let source = "<article>🍏 Résumé</article>\r\n<style>body { margin: 42px; }</style>\n<script>const value = 123;</script>";
    let spans = painted("article.html", source);
    assert_eq!(paint(&spans, source, "article"), (0x0122863a, 0x0185e89d));
    assert_eq!(paint(&spans, source, "body"), (0x0122863a, 0x0185e89d));
    assert_eq!(paint(&spans, source, "px"), (0x016f42c1, 0x01b392f0));
    assert_eq!(paint(&spans, source, "const"), (0x01d73a49, 0x01f97583));
    for number in ["123", "42"] {
        assert_eq!(paint(&spans, source, number), (0x01005cc5, 0x0179b8ff));
    }
}

#[test]
fn markup_preserves_inline_traits_and_fenced_code() {
    let source = "# Héllo\n\n**Strong** and _italic_\n\n~~~swift\nlet value = 2048\n~~~\n";
    let spans = painted("Notes.md", source);
    assert_eq!(
        paint(&spans, source, "Héllo"),
        (BOLD | 0x01005cc5, BOLD | 0x0179b8ff)
    );
    assert_eq!(
        paint(&spans, source, "Strong"),
        (BOLD | 0x0124292e, BOLD | 0x01e1e4e8)
    );
    assert_eq!(
        paint(&spans, source, "italic"),
        (ITALIC | 0x0124292e, ITALIC | 0x01e1e4e8)
    );
    assert_eq!(paint(&spans, source, "2048"), (0x01005cc5, 0x0179b8ff));
}

#[test]
fn local_names_do_not_inherit_builtin_styles() {
    let builtin = "function use() { console.log(1); }";
    let local = "function use() { let console = {}; console.log(1); }";
    let a = painted("script.js", builtin);
    let b = painted("script.js", local);
    let system = paint(&a, builtin, "console.log");
    assert_eq!(system, (0x01005cc5, 0x0179b8ff));
    assert_ne!(system, paint(&b, local, "console.log"));
}

#[test]
fn concurrent_documents_do_not_share_queries_in_progress() {
    let source = "struct Café { var value: Int = 123 }";
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..4)
            .map(|_| scope.spawn(|| painted("doc.swift", source)))
            .collect();
        for worker in workers {
            let spans = worker.join().unwrap();
            assert_eq!(paint(&spans, source, "123"), (0x01005cc5, 0x0179b8ff));
        }
    });
}

#[test]
fn rejects_incomplete_unsorted_or_partial_utf8_results() {
    for words in [
        &[0, 2, 0][..],
        &[1, 2, 0, 0],
        &[0, 1, 0, 0],
        &[0, 5, 0, 0],
        &[3, 3, 0, 0],
        &[2, 4, 0, 0, 3, 4, 0, 0],
        &[2, 4, 0, 0, 0, 2, 0, 0],
    ] {
        assert_eq!(decode("éé", words), None);
    }
}

#[test]
fn preserves_gaps_and_rejects_overlapping_or_non_scalar_offsets() {
    let spans = |a: std::ops::Range<u32>, b: std::ops::Range<u32>| {
        decode("α雪🐈", &[a.start, a.end, 1, 1, b.start, b.end, 1, 1])
    };
    assert!(spans(0..2, 2..9).is_some());
    assert!(spans(0..2, 5..9).is_some());
    assert!(spans(0..1, 2..9).is_none());
    assert!(spans(0..2, 3..9).is_none());
    assert!(spans(0..2, 5..10).is_none());
    assert!(spans(0..5, 2..9).is_none());
    assert!(spans(5..9, 0..2).is_none());
}

#[test]
fn javascript_constants_recognize_unicode_decimal_digits() {
    let source = "const A1 = 1, A１ = 2, A١ = 3, A𝟙 = 4, A字 = 5;";
    let spans = painted("labels.js", source);
    let constant = paint(&spans, source, "A1");
    assert_eq!(constant, (0x01005cc5, 0x0179b8ff));
    for name in ["A１", "A١", "A𝟙"] {
        assert_eq!(paint(&spans, source, name), constant, "{name}");
    }
    assert_ne!(paint(&spans, source, "A字"), constant);
}

#[test]
fn code_info_strings_use_language_names_and_aliases_instead_of_path_extensions() {
    for (label, path, text) in [
        ("Ts", "test.ts", "const n: number = 1;"),
        ("C++", "view.hpp", "struct Item {};"),
        ("golang", "doc.go", "package main"),
        (" js\tlinenums title", "app.js", "function greet() {}"),
        ("  JSONC  ", "test.json", "{\"items\": []}"),
        ("patch", "new.diff", "+new line\n"),
        ("py", "script.py", "print(True)"),
        ("rust", "src/lib.rs", "fn main() {}"),
    ] {
        assert!(supports_code(label), "{label}");
        assert_eq!(highlight_code(label, text), Some(painted(path, text)));
    }
    for label in [
        "",
        " ",
        "source.js",
        ".js",
        "other ts",
        "markdown_inline",
        "js\0",
    ] {
        assert!(!supports_code(label), "{label}");
        assert!(highlight_code(label, "").is_none());
    }
    assert!(!supports_code(&format!("js {}", "a".repeat(4096))));
    assert!(highlight_code("rust", &"a".repeat(MAX_BYTES + 1)).is_none());
    assert_eq!(highlight_code("JS", ""), Some(vec![]));
}

#[test]
fn entire_code_fence_keeps_multiline_comments_interpolation_and_utf8_offsets() {
    let text = "/* 🌱\n苗 */\nconst plants = [\"basil\", \"lettuce\"];\nconsole.log(`Water ${plants.length} pots`);";
    let spans = highlight_code("javascript", text).unwrap();
    assert_eq!(spans, painted("garden.js", text));
    assert_eq!(paint(&spans, text, "苗"), paint(&spans, text, "/*"));
    assert_eq!(paint(&spans, text, "const").1, 0x01f97583);
    assert_eq!(paint(&spans, text, "log").1, 0x01b392f0);
    assert_eq!(paint(&spans, text, "Water").1, 0x019ecbff);
    assert_ne!(paint(&spans, text, "Water"), paint(&spans, text, "length"));
}

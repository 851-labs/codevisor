pub(super) const OMITTED: &str = "[Sensitive output omitted]";

pub(super) fn diagnostic_line(line: &str) -> String {
    let line: String = line
        .chars()
        .filter(|ch| !ch.is_control() || *ch == '\t')
        .collect();
    let lower = line.to_ascii_lowercase();
    let sensitive = [
        "authorization:",
        "bearer ",
        "password",
        "api_key",
        "api-key",
        "apikey",
        "token=",
        "token:",
        "token\"",
        "secret",
        "cookie:",
        "ghp_",
        "github_pat_",
        "sk-",
    ]
    .iter()
    .any(|marker| lower.contains(marker));
    let private_url = line.contains("://") && line.contains(['?', '@']);
    if sensitive || private_url {
        OMITTED.into()
    } else {
        line
    }
}

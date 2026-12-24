use super::*;

pub(super) fn parse(line: &str) -> Result<(String, Vec<String>)> {
    ensure!(
        !line.contains('\0'),
        "A command can’t contain a null character."
    );
    let mut parts = Vec::new();
    let mut word = None::<String>;
    let mut quote = None;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch.is_whitespace() && quote.is_none() {
            if let Some(token) = word.take() {
                parts.push(token);
            }
            continue;
        }
        let token = word.get_or_insert_default();
        if Some(ch) == quote {
            quote = None;
        } else if matches!(ch, '\'' | '"') && quote.is_none() {
            quote = Some(ch);
        } else if ch == '\\' && quote != Some('\'') {
            let drive = token.as_bytes().get(1) == Some(&b':');
            if drive || token.starts_with("\\\\") {
                token.push('\\');
            } else if token.is_empty() && chars.next_if_eq(&'\\').is_some() {
                token.push_str("\\\\");
            } else {
                token.push(
                    chars
                        .next()
                        .context("The command ends with an incomplete escape.")?,
                );
            }
        } else {
            token.push(ch);
        }
    }
    ensure!(quote.is_none(), "Close the quoted part of the command.");
    parts.extend(word);
    let mut parts = parts.into_iter();
    let command = parts
        .next()
        .filter(|c| !c.trim().is_empty())
        .context("Enter a command to run.")?;
    ensure!(
        !command.chars().any(char::is_control),
        "Check the program name."
    );
    Ok((command, parts.collect()))
}

pub(in crate::plugins) fn format(command: &str, args: &[String]) -> String {
    std::iter::once(command)
        .chain(args.iter().map(String::as_str))
        .map(quote)
        .collect::<Vec<_>>()
        .join(" ")
}

fn quote(value: &str) -> String {
    if !value.is_empty()
        && value
            .chars()
            .all(|c| c.is_alphanumeric() || "_@%+=:,./-".contains(c))
    {
        value.into()
    } else {
        format!("'{}'", value.replace('\'', "'\"'\"'"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_round_trip_without_interpretation_or_loss() {
        let command = r"C:\Program Files\service.exe";
        let args = [
            "",
            "a'b",
            "a\\b",
            "two words",
            "\"Hello\"",
            "$HOME",
            "a;b",
            "Ω+",
        ]
        .map(str::to_owned);
        assert_eq!(
            parse(&format(command, &args)).unwrap(),
            (command.into(), args.to_vec())
        );
        let (command, args) = parse(r#"tool --value="two words" a\ b ''"#).unwrap();
        assert_eq!(command, "tool");
        assert_eq!(args, ["--value=two words", "a b", ""]);
    }

    #[test]
    fn accepts_windows_paths_and_rejects_incomplete_commands() {
        for path in [r"C:\bin\service.exe", r"\\server\volume\service.exe"] {
            assert_eq!(parse(path).unwrap().0, path);
        }
        for command in ["", "''", "'missing", "missing\"", "dangling\\", "tool\0arg"] {
            assert!(parse(command).is_err());
        }
    }
}

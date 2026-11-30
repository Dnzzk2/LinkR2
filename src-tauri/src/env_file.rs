//! Minimal `.env` support.
//!
//! The backend reads its whole configuration from the process environment.
//! Developers expect a repository `.env` to be picked up, so the nearest one is
//! loaded at startup. Real environment variables always win, which keeps
//! packaged launches and CI in control.

use std::path::PathBuf;

/// Load the nearest `.env` file into the process environment.
pub fn load() {
    let Some(path) = locate() else { return };
    let Ok(contents) = std::fs::read_to_string(&path) else {
        return;
    };
    for (key, value) in parse(&contents) {
        if std::env::var_os(&key).is_none() {
            std::env::set_var(key, value);
        }
    }
}

/// `R2LAB_ENV_FILE` wins; otherwise walk from the working directory up to two
/// parents, which covers both `npm run dev` at the root and the packaged app.
fn locate() -> Option<PathBuf> {
    if let Some(explicit) = std::env::var_os("R2LAB_ENV_FILE") {
        let path = PathBuf::from(explicit);
        return path.is_file().then_some(path);
    }
    let mut dir = std::env::current_dir().ok()?;
    for _ in 0..3 {
        let candidate = dir.join(".env");
        if candidate.is_file() {
            return Some(candidate);
        }
        if !dir.pop() {
            break;
        }
    }
    None
}

fn parse(contents: &str) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    for raw in contents.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line).trim_start();
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            continue;
        }
        pairs.push((key.to_string(), unquote(value.trim())));
    }
    pairs
}

fn unquote(value: &str) -> String {
    let bytes = value.as_bytes();
    if bytes.len() >= 2 {
        let first = bytes[0];
        if (first == b'"' || first == b'\'') && bytes[bytes.len() - 1] == first {
            return value[1..value.len() - 1].to_string();
        }
    }
    value.to_string()
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn parses_plain_quoted_and_exported_lines() {
        let pairs = parse(
            "# a comment\n\
             PLAIN=value\n\
             export EXPORTED=one\n\
             QUOTED=\"with spaces\"\n\
             SINGLE='single'\n\
             EMPTY=\n\
             NO_EQUALS\n\
             BAD KEY=value\n",
        );
        assert_eq!(
            pairs,
            vec![
                ("PLAIN".to_string(), "value".to_string()),
                ("EXPORTED".to_string(), "one".to_string()),
                ("QUOTED".to_string(), "with spaces".to_string()),
                ("SINGLE".to_string(), "single".to_string()),
                ("EMPTY".to_string(), String::new()),
            ]
        );
    }
}

use anyhow::{Context, Result};
use std::{env, path::PathBuf};

/// Use the same client-specific CA inputs as CloudTunnelEndpoint. Only the
/// relay transport receives these roots. Normal HTTP requests keep their defaults.
pub(super) async fn anchors() -> Result<Vec<String>> {
    configured(
        env::var("CODEVISOR_NET_CA_PEM").ok(),
        env::var_os("CODEVISOR_NET_CA_FILE").map(PathBuf::from),
    )
    .await
}

async fn configured(inline: Option<String>, file: Option<PathBuf>) -> Result<Vec<String>> {
    if let Some(pem) = inline.filter(|s| !s.trim().is_empty()) {
        return Ok(vec![pem]);
    }
    let Some(path) = file.filter(|p| !p.as_os_str().is_empty()) else {
        return Ok(Vec::new());
    };
    let pem = tokio::fs::read_to_string(path)
        .await
        .context("Cannot read relay trust anchors")?;
    Ok(vec![pem])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn inline_anchors_override_a_file_and_missing_configuration_keeps_standard_roots() {
        assert!(configured(None, None).await.unwrap().is_empty());
        let missing = PathBuf::from("missing-development-anchor");
        assert_eq!(
            configured(Some("inline".into()), Some(missing.clone()))
                .await
                .unwrap(),
            ["inline"]
        );
        assert!(configured(None, Some(missing)).await.is_err());
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        assert!(configured(None, Some(path)).await.unwrap()[0].contains("desktop-relay"));
    }
}

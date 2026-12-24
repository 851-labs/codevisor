use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Outcome {
    removed: bool,
    personal_git_hub_installation: Option<String>,
}

impl Outcome {
    fn message(&self, personal: bool) -> Option<&'static str> {
        if !self.removed {
            return Some("Couldn’t remove this account. Refresh and try again.");
        }
        (personal && !matches!(self.personal_git_hub_installation.as_deref(), Some("uninstalled" | "absent")))
            .then_some("Signed out. Couldn’t confirm removal of Codevisor Agent from your personal account. Check GitHub Settings → Applications → Installed GitHub Apps.")
    }
}

struct Removal {
    path: String,
    personal: bool,
    detail: String,
}

impl Account {
    fn removal(&self, path: &str) -> Removal {
        let github = self.plugin == "dev.codevisor/github" && self.is_oauth();
        let personal = github
            && self
                .github_installations
                .as_ref()
                .is_none_or(|items| items.iter().any(|item| item.kind == "user"));
        let mut path = format!("{path}/{}", segment(&self.id));
        let mut detail = "Chats and automations using this account will lose access.".to_owned();
        if personal {
            path.push_str("?uninstallPersonalGitHub=true");
            detail.push_str(" This will uninstall Codevisor Agent from your personal GitHub account if installed.");
        }
        if github {
            detail.push_str(" Organization installations won’t change.");
        }
        Removal {
            path,
            personal,
            detail,
        }
    }

    pub(super) fn remove(&self, path: &str, name: &str) -> Action {
        let removal = self.removal(path);
        let (title, submit) = if self.is_oauth() {
            (format!("Sign out of “{name}”?"), "Sign Out")
        } else {
            (format!("Remove “{name}”?"), "Remove Account")
        };
        Call::Delete(removal.path)
            .then(move |pane, result: Outcome, cx| {
                if result.removed {
                    pane.saved(cx);
                }
                pane.error = result.message(removal.personal).map(str::to_owned);
            })
            .confirm(title, removal.detail, submit)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn github(method: &str, installations: Option<Value>) -> Account {
        serde_json::from_value(json!({
            "id":"example", "plugin":"dev.codevisor/github", "method":method,
            "values":{}, "secretsSet":[], "status":"ok", "githubInstallations":installations
        }))
        .unwrap()
    }

    #[test]
    fn preview_matches_exactly_when_personal_github_removal_is_requested() {
        let install = |kind: &str| json!({"login":"fixture","kind":kind,"repositorySelection":"all","suspended":false});
        for (account, personal) in [
            (github("oauth2", None), true),
            (github("oauth2", Some(json!([]))), false),
            (
                github("oauth2", Some(json!([install("organization")]))),
                false,
            ),
            (
                github(
                    "oauth2",
                    Some(json!([install("organization"), install("user")])),
                ),
                true,
            ),
            (github("fields", None), false),
        ] {
            let plan = account.removal("/v1/plugins/demo/accounts");
            assert_eq!(plan.personal, personal);
            assert_eq!(
                plan.path.ends_with("?uninstallPersonalGitHub=true"),
                personal
            );
            assert_eq!(plan.detail.contains("uninstall Codevisor Agent"), personal);
            assert_eq!(
                plan.detail
                    .contains("Organization installations won’t change"),
                account.is_oauth()
            );
        }
        let mut other = github("oauth2", None);
        other.plugin = "example/other".into();
        assert!(!other.removal("/accounts").personal);
    }

    #[test]
    fn sign_out_only_confirms_uninstall_when_reported_by_server() {
        for outcome in ["absent", "uninstalled", "unconfirmed"] {
            let result: Outcome = serde_json::from_value(json!({
                "removed":true, "personalGitHubInstallation":outcome
            }))
            .unwrap();
            assert_eq!(result.message(true).is_some(), outcome == "unconfirmed");
            assert!(result.message(false).is_none());
        }
        let missing: Outcome = serde_json::from_value(json!({"removed":true})).unwrap();
        assert!(missing.message(true).is_some());
        let failed: Outcome = serde_json::from_value(json!({"removed":false})).unwrap();
        assert!(failed.message(false).is_some());
    }
}

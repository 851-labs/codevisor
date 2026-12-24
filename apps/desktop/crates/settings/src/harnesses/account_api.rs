use super::*;

#[derive(Clone)]
pub(super) struct AccountApi {
    harness: String,
    path: String,
    shared: bool,
    id: Option<String>,
}

impl AccountApi {
    pub fn new(harness: &str) -> Self {
        let shared = matches!(
            harness,
            "claude-code" | "codex" | "muse-code" | "antigravity" | "grok-build"
        );
        let resource = if shared {
            "shared-accounts"
        } else {
            "accounts"
        };
        Self {
            harness: harness.to_owned(),
            path: format!("/v1/harnesses/{}/{resource}", segment(harness)),
            shared,
            id: None,
        }
    }

    pub fn member(harness: &str, id: &str) -> Self {
        let mut api = Self::new(harness);
        if !api.shared {
            api.path.push_str(&format!("/{}", segment(id)));
        }
        api.id = Some(id.to_owned());
        api
    }

    fn shared(&self, action: &'static str, mut body: Value) -> Call {
        body["action"] = json!(action);
        if let Some(id) = &self.id {
            body["accountId"] = json!(id);
        }
        match action {
            "list" => Call::PostField(self.path.clone(), body, "accounts"),
            "login" | "answer" => Call::PostField(self.path.clone(), body, "flow"),
            "probe" | "create" => Call::PostField(self.path.clone(), body, "account"),
            _ => Call::Post(self.path.clone(), body),
        }
    }

    pub fn list(&self) -> Call {
        if self.shared {
            self.shared("list", json!({}))
        } else {
            Call::Get(self.path.clone())
        }
    }

    pub fn shared_accounts(&self) -> bool {
        self.shared
    }

    pub fn accepts(&self, account: &accounts::Account) -> bool {
        self.harness == account.harness_id
            && valid_id(&account.id)
            && account.supported_profile()
            && self.id.as_ref().is_none_or(|id| id == &account.id)
    }

    pub fn matches_flow(&self, account_id: &str, api_key: bool) -> bool {
        let temporary_profile = self.id.is_some()
            && self.shared
            && self.harness != "grok-build"
            && !api_key
            && uuid::Uuid::try_parse(account_id)
                .is_ok_and(|id| id.get_version_num() == 4 && id.to_string() == account_id);
        self.id.as_deref() == Some(account_id) || temporary_profile
    }

    pub fn create(&self, label: Option<&str>) -> Call {
        let body = match label {
            Some(name) => json!({"label":name}),
            None => json!({}),
        };
        if self.shared {
            self.shared("create", body)
        } else {
            Call::Post(self.path.clone(), body)
        }
    }

    pub fn rename(&self, label: &str) -> Call {
        let body = json!({"label":label});
        if self.shared {
            self.shared("rename", body)
        } else {
            Call::Patch(self.path.clone(), body)
        }
    }

    pub fn remove(&self) -> Call {
        if self.shared {
            self.shared("remove", json!({}))
        } else {
            Call::Delete(self.path.clone())
        }
    }

    pub fn logout(&self) -> Call {
        if self.shared {
            self.shared("logout", json!({}))
        } else {
            Call::Post(format!("{}/logout", self.path), json!({}))
        }
    }

    pub fn activate(&self) -> Call {
        if self.shared {
            self.shared("activate", json!({}))
        } else {
            Call::Post(format!("{}/activate", self.path), json!({}))
        }
    }

    pub fn probe(&self) -> Call {
        if self.shared {
            self.shared("probe", json!({}))
        } else {
            Call::Post(format!("{}/auth/probe", self.path), json!({}))
        }
    }

    pub fn login(&self, body: Value) -> Call {
        if self.shared {
            self.shared("login", body)
        } else {
            Call::Post(format!("{}/login", self.path), body)
        }
    }

    pub fn answer(&self, id: &str, code: &str) -> Call {
        if self.shared {
            self.shared("answer", json!({"flowId":id,"code":code}))
        } else {
            Call::Post(
                format!("{}/login/{}/answer", self.path, segment(id)),
                json!({"code":code}),
            )
        }
    }

    pub fn cancel(&self, id: &str) -> Call {
        if self.shared {
            self.shared("cancel", json!({"flowId":id}))
        } else {
            Call::Delete(format!("{}/login/{}", self.path, segment(id)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_shared_oauth_can_return_a_temporary_login_profile() {
        let temporary = "00000000-0000-4000-8000-000000000001";
        for harness in ["claude-code", "codex", "antigravity", "muse-code"] {
            let api = AccountApi::member(harness, "shared-work");
            assert!(api.matches_flow(temporary, false));
            assert!(api.matches_flow("shared-work", true));
            assert!(!api.matches_flow("shared-other", false));
            assert!(!api.matches_flow(temporary, true));
            assert!(!api.matches_flow("00000000-0000-0000-0000-000000000000", false));
            let Call::PostField(path, body, "flow") = api.answer("attempt", "fixture") else {
                panic!()
            };
            assert_eq!(path, format!("/v1/harnesses/{harness}/shared-accounts"));
            assert_eq!(
                body,
                json!({"action":"answer","accountId":"shared-work","flowId":"attempt","code":"fixture"})
            );
        }
        assert!(!AccountApi::member("grok-build", "native").matches_flow(temporary, false));
        assert!(!AccountApi::member("cursor", "native").matches_flow(temporary, false));
        assert!(!AccountApi::new("codex").matches_flow(temporary, false));
    }

    #[test]
    fn fleet_accounts_share_the_same_endpoint_for_every_flow_step() {
        for id in [
            "claude-code",
            "codex",
            "antigravity",
            "muse-code",
            "grok-build",
        ] {
            let endpoint = format!("/v1/harnesses/{id}/shared-accounts");
            let api = AccountApi::member(id, "shared-x");
            let Call::PostField(path, body, "flow") = api.login(json!({"methodId":"browser"}))
            else {
                panic!()
            };
            assert_eq!(path, endpoint);
            assert_eq!(
                body,
                json!({"action":"login","accountId":"shared-x","methodId":"browser"})
            );
            let Call::Post(path, body) = api.cancel("attempt") else {
                panic!()
            };
            assert_eq!(path, endpoint);
            assert_eq!(
                body,
                json!({"action":"cancel","accountId":"shared-x","flowId":"attempt"})
            );
        }
    }

    #[test]
    fn machine_account_flow_encodes_ids_and_keeps_codes_out_of_paths() {
        let api = AccountApi::member("machine tool", "x/y");
        let Call::Post(path, body) = api.answer("flow#1", "secret") else {
            panic!()
        };
        assert_eq!(
            path,
            "/v1/harnesses/machine%20tool/accounts/x%2Fy/login/flow%231/answer"
        );
        assert_eq!(body, json!({"code":"secret"}));
    }
}

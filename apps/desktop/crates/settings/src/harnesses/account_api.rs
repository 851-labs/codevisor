use super::*;

#[derive(Clone)]
pub(super) struct AccountApi {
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

use super::*;
use credentials::{Change, Outcome, Revision, Source};
use serde_json::Map;

#[derive(Clone)]
pub(super) struct Shared {
    profile: Option<String>,
    versions: Vec<Revision>,
}

#[derive(Clone)]
pub(super) struct Key {
    pub value: String,
    pub metadata: Option<Value>,
}

impl Shared {
    pub fn new(doc: &Document, profile: Option<&str>) -> Self {
        let mut versions = vec![doc.revision(Source::providers(profile))];
        if profile.is_some() {
            versions.push(doc.revision(Source::Profiles));
        }
        Self {
            profile: profile.map(str::to_owned),
            versions,
        }
    }

    fn path(&self) -> String {
        let harness = if self.profile.is_some() {
            "opencode"
        } else {
            "pi"
        };
        format!("/v1/harnesses/{harness}/shared-accounts")
    }

    fn action(&self, action: &str) -> Value {
        let mut body = json!({"action":action});
        if let Some(profile) = &self.profile {
            body["accountId"] = json!(profile);
        }
        body
    }

    pub fn list(&self) -> Call {
        let field = if self.profile.is_some() {
            "openCodeProviders"
        } else {
            "piProviders"
        };
        Call::PostField(self.path(), self.action("providers"), field)
    }

    pub fn login(&self, provider: &str, method: Value) -> Result<Call> {
        ensure!(
            valid_id(provider) && method.get("apiKey").is_none(),
            "Unexpected login method"
        );
        let mut body = self.action("login");
        body["providerId"] = json!(provider);
        let field = if self.profile.is_some() {
            let id = method["methodId"]
                .as_str()
                .filter(|id| valid_id(id))
                .context("Missing OAuth method")?;
            body["methodId"] = json!(id);
            if let Some(inputs) = method.get("inputs") {
                body["inputs"] = inputs.clone();
            }
            "openCodeFlow"
        } else {
            ensure!(method["method"] == "oauth", "Expected Pi OAuth");
            body["methodId"] = json!("oauth");
            "piFlow"
        };
        Ok(Call::PostField(self.path(), body, field))
    }

    fn logout(&self, provider: &str) -> Call {
        let mut body = self.action("logout");
        body["providerId"] = json!(provider);
        Call::Post(self.path(), body)
    }

    fn key_type(&self) -> &'static str {
        if self.profile.is_some() {
            "api"
        } else {
            "api_key"
        }
    }

    fn keys(&self, doc: &Document) -> Result<Map<String, Value>> {
        let Some(content) = doc.content(&Source::providers(self.profile.as_deref()))? else {
            return Ok(Map::new());
        };
        let keys: Map<String, Value> = serde_json::from_str(content)?;
        for (id, credential) in &keys {
            ensure!(
                valid_id(id)
                    && (credential["type"] == self.key_type()
                        || (self.profile.is_some() && credential["type"] == "wellknown")),
                "Unexpected shared credential"
            );
        }
        Ok(keys)
    }

    pub fn merge(&self, doc: &Document, providers: &mut Vec<Provider>) -> Result<()> {
        let keys = self.keys(doc)?;
        let mut known = HashSet::new();
        for provider in providers.iter_mut() {
            known.insert(provider.id.clone());
            if provider.oauth() {
                provider.stored = keys.contains_key(&provider.id);
                continue;
            }
            provider.account_label = None;
            provider.credential_type = None;
        }
        for id in
            keys.keys()
                .map(String::as_str)
                .chain(["anthropic", "openai", "openrouter", "google"])
        {
            if known.insert(id.into()) {
                providers.push(self.fallback(id));
            }
        }
        for provider in providers {
            if let Some(entry) = keys.get(&provider.id)
                && !provider.oauth()
            {
                provider.credential_type = entry["type"].as_str().map(str::to_owned);
                provider.stored = true;
            }
        }
        Ok(())
    }

    pub(super) fn inherited(
        &self,
        doc: &Document,
        providers: &mut [Provider],
    ) -> Result<Vec<String>> {
        let mut keys = self.keys(doc)?;
        let mut names = Vec::new();
        for provider in providers {
            if keys.remove(&provider.id).is_some() && !provider.oauth() {
                provider.stored = true;
                names.push(provider.name.clone());
            }
        }
        names.extend(keys.keys().map(|id| Self::provider_name(id).to_owned()));
        names.sort_by_cached_key(|name| name.to_lowercase());
        Ok(names)
    }

    fn provider_name(id: &str) -> &str {
        match id {
            "anthropic" => "Anthropic",
            "openai" => "OpenAI",
            "google" => "Google",
            "openrouter" => "OpenRouter",
            "opencode" => "OpenCode Zen",
            "github-copilot" => "GitHub Copilot",
            "groq" => "Groq",
            "xai" => "xAI",
            "mistral" => "Mistral",
            "deepseek" => "DeepSeek",
            "amazon-bedrock" => "Amazon Bedrock",
            "azure" => "Azure",
            "cerebras" => "Cerebras",
            "cloudflare" => "Cloudflare",
            other => other,
        }
    }

    fn fallback(&self, id: &str) -> Provider {
        let method = if self.profile.is_none() {
            Method::Pi("api_key".into())
        } else {
            Method::OpenCode {
                id: "0".into(),
                label: "API Key".into(),
                kind: "api".into(),
                prompts: vec![],
            }
        };
        Provider {
            id: id.into(),
            name: Self::provider_name(id).into(),
            methods: vec![method],
            credential_type: None,
            account_label: None,
            stored: false,
        }
    }

    fn updated(&self, doc: &Document, provider: &str, key: Option<&Key>) -> Result<String> {
        ensure!(valid_id(provider), "Select a provider");
        let mut fields = self.keys(doc)?;
        if let Some(key) = key {
            let value = key.value.trim();
            ensure!(
                !value.is_empty() && !value.contains(char::is_control),
                "Enter an API key"
            );
            let entry = fields
                .entry(provider)
                .or_insert_with(|| json!({"type":self.key_type()}));
            ensure!(entry["type"] == self.key_type(), "Unsupported credential");
            entry["key"] = json!(value);
            if let Some(inputs) = &key.metadata {
                ensure!(
                    self.profile.is_some()
                        && inputs
                            .as_object()
                            .is_some_and(|map| map.values().all(Value::is_string)),
                    "Unexpected provider fields"
                );
                entry["metadata"] = inputs.clone();
            }
        } else {
            ensure!(fields.remove(provider).is_some(), "Credential not found");
        }
        Ok(serde_json::to_string(&fields)?)
    }

    pub fn edit(&self, host: &Host, provider: Selection, key: Option<Key>) -> Action {
        let host = host.clone();
        let shared = self.clone();
        Action::new(move |pane, cx| {
            let host = host.clone();
            let shared = shared.clone();
            let provider = provider.clone();
            let key = key.clone();
            pane.run(
                cx,
                async move { shared.apply(&host, &provider, key).await },
                |pane, outcome, cx| outcome.present(pane, cx),
            );
        })
    }

    async fn apply(&self, host: &Host, provider: &Selection, key: Option<Key>) -> Result<Outcome> {
        let catalog: Vec<Provider> = host.send(self.list()).await?;
        let backend = self.profile.clone().map_or(Backend::Pi, Backend::OpenCode);
        Catalog::validate(&backend, &catalog)?;
        if catalog.iter().any(|p| p.id == provider.id && p.oauth()) != provider.oauth {
            return Ok(Outcome::Conflict);
        }
        if provider.oauth && !provider.stored && key.is_none() {
            if !Document::load(host).await?.current(&self.versions) {
                return Ok(Outcome::Conflict);
            }
            host.send::<Value>(self.logout(&provider.id)).await?;
            return Ok(Outcome::Saved);
        }
        let source = Source::providers(self.profile.as_deref());
        let outcome = Document::update(host, &self.versions, |doc| {
            let updated = self.updated(doc, &provider.id, key.as_ref())?;
            Ok(vec![Change::put(source, updated)])
        })
        .await?;
        if provider.oauth
            && matches!(outcome, Outcome::Saved)
            && host.send::<Value>(self.logout(&provider.id)).await.is_err()
        {
            return Ok(Outcome::Pending);
        }
        Ok(outcome)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use credentials::fixture;

    fn key(value: &str) -> Key {
        Key {
            value: value.into(),
            metadata: None,
        }
    }

    #[test]
    fn shared_provider_actions_use_oauth_envelopes_and_never_accept_a_static_key() {
        let doc = fixture(&[]);
        let pi = Shared::new(&doc, None);
        let Call::PostField(path, body, "piProviders") = pi.list() else {
            panic!()
        };
        assert_eq!(path, "/v1/harnesses/pi/shared-accounts");
        assert_eq!(body, json!({"action":"providers"}));
        let Call::PostField(_, body, "piFlow") =
            pi.login("example", json!({"method":"oauth"})).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            body,
            json!({"action":"login","providerId":"example","methodId":"oauth"})
        );
        assert!(pi.login("example", json!({"method":"api_key"})).is_err());
        let profile = Shared::new(&doc, Some("default"));
        let Call::PostField(path, body, "openCodeProviders") = profile.list() else {
            panic!()
        };
        assert_eq!(path, "/v1/harnesses/opencode/shared-accounts");
        assert_eq!(body, json!({"action":"providers","accountId":"default"}));
        let method = json!({"methodId":"device","inputs":{"region":"west"},"accountId":"wrong"});
        let Call::PostField(_, body, "openCodeFlow") = profile.login("example", method).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            body,
            json!({
                "action":"login","accountId":"default","providerId":"example","methodId":"device",
                "inputs":{"region":"west"}
            })
        );
        let managed = Shared::new(&doc, Some("shared-example"));
        let Call::Post(path, body) = managed.logout("example") else {
            panic!()
        };
        assert_eq!(path, "/v1/harnesses/opencode/shared-accounts");
        assert_eq!(
            body,
            json!({"action":"logout","accountId":"shared-example","providerId":"example"})
        );
        for target in [pi, profile, managed] {
            assert!(
                target
                    .login(
                        "example",
                        json!({"method":"oauth","methodId":"device","apiKey":"fixture"})
                    )
                    .is_err()
            );
        }
    }

    #[test]
    fn replacing_and_removing_a_pi_key_preserves_other_providers_and_sibling_fields() {
        let initial = json!({
            "openai":{"type":"api_key","key":"old","region":"east"},
            "other":{"type":"api_key","key":"keep"}
        });
        let doc = fixture(&[
            ("pi-auth", &initial.to_string()),
            ("opencode-auth", "unrelated"),
        ]);
        let pi = Shared::new(&doc, None);
        let update = pi.updated(&doc, "openai", Some(&key("  next  "))).unwrap();
        let saved: Value = serde_json::from_str(&update).unwrap();
        assert_eq!(
            saved["openai"],
            json!({"type":"api_key","key":"next","region":"east"})
        );
        assert_eq!(saved["other"], initial["other"]);
        let removed = pi.updated(&doc, "openai", None).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&removed).unwrap(),
            json!({"other":initial["other"]})
        );
        let added = pi
            .updated(&fixture(&[]), "openai", Some(&key("fixture")))
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&added).unwrap(),
            json!({"openai":{"type":"api_key","key":"fixture"}})
        );
        assert!(pi.updated(&doc, "other", Some(&key("  "))).is_err());
        assert!(pi.updated(&doc, "absent", None).is_err());
    }

    #[test]
    fn opencode_profile_keys_are_scoped_and_metadata_is_replaced_only_when_supplied() {
        let managed = json!({"example":{"type":"api","key":"old","metadata":{"region":"west"}}});
        let doc = fixture(&[
            ("opencode-auth", "{}"),
            ("opencode-profile:shared-example", &managed.to_string()),
        ]);
        let shared = Shared::new(&doc, Some("shared-example"));
        let mut next = key("new");
        let update = |next: &Key| -> Value {
            serde_json::from_str(&shared.updated(&doc, "example", Some(next)).unwrap()).unwrap()
        };
        assert_eq!(
            update(&next)["example"]["metadata"],
            managed["example"]["metadata"]
        );
        next.metadata = Some(json!({"region":"east"}));
        assert_eq!(
            update(&next),
            json!({"example":{"type":"api","key":"new","metadata":{"region":"east"}}})
        );
        assert_eq!(shared.updated(&doc, "example", None).unwrap(), "{}");
        let default = Shared::new(&doc, Some("default"));
        assert!(default.updated(&doc, "example", None).is_err());
        next.metadata = Some(json!({"region":1}));
        assert!(shared.updated(&doc, "example", Some(&next)).is_err());
    }

    #[test]
    fn unknown_documents_rotating_tokens_and_external_credentials_are_not_overwritten() {
        for bad in [
            "not-json",
            "[]",
            r#"{"example":{"type":"oauth"}}"#,
            r#"{"example":{"type":"api_key"}}"#,
        ] {
            let doc = fixture(&[("opencode-auth", bad)]);
            let shared = Shared::new(&doc, Some("default"));
            assert!(shared.updated(&doc, "other", Some(&key("new"))).is_err());
        }
        let doc = fixture(&[("opencode-auth", r#"{"example":{"type":"wellknown"}}"#)]);
        let shared = Shared::new(&doc, Some("default"));
        assert!(shared.updated(&doc, "example", Some(&key("new"))).is_err());
        assert_eq!(shared.updated(&doc, "example", None).unwrap(), "{}");
    }

    #[test]
    fn an_oauth_only_removal_becomes_stale_if_a_key_or_profile_appears() {
        let original = fixture(&[]);
        let shared = Shared::new(&original, Some("default"));
        assert!(original.current(&shared.versions));
        let key = r#"{"example":{"type":"api","key":"new"}}"#;
        assert!(!fixture(&[("opencode-auth", key)]).current(&shared.versions));
        assert!(!fixture(&[("profiles:opencode", "changed")]).current(&shared.versions));
        assert!(fixture(&[("pi-auth", "{}")]).current(&shared.versions));
    }

    #[test]
    fn provider_catalog_prefers_oauth_then_static_credentials_and_includes_known_key_options() {
        let entries =
            json!({"example":{"type":"api","key":"fixture"},"xai":{"type":"api","key":"other"}});
        let doc = fixture(&[("opencode-auth", &entries.to_string())]);
        let shared = Shared::new(&doc, Some("default"));
        let mut catalog: Vec<Provider> = serde_json::from_value(json!([
            {"id":"example","name":"Example","methods":[],"credentialType":"oauth","accountLabel":"Work"},
            {"id":"openai","name":"OpenAI","methods":[],"credentialType":"api","accountLabel":"Machine only"}
        ])).unwrap();
        shared.merge(&doc, &mut catalog).unwrap();
        assert_eq!(catalog[0].credential(), "Work");
        let selected = Selection::from(&catalog[0]);
        assert!(selected.oauth && selected.stored);
        assert_eq!(selected.id, "example");
        assert_eq!(catalog[1].credential(), "");
        assert!(catalog[1].account_label.is_none());
        let extra = catalog.iter().find(|p| p.id == "xai").unwrap();
        assert_eq!(extra.credential(), "API Key");
        assert_eq!(extra.name, "xAI");
        assert_eq!(catalog.iter().filter(|p| p.id == "openai").count(), 1);
        assert!(
            catalog
                .iter()
                .any(|p| p.id == "openrouter" && !p.methods.is_empty())
        );
    }
}

use super::{Identity, Problem, Uuid};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use zeroize::Zeroizing;

impl Identity {
    /// Returns the credential for storage in the OS vault, never in the profile file.
    pub fn mint() -> anyhow::Result<(Self, Zeroizing<String>)> {
        let (identity, raw) = Self::generate()?;
        let mut encoded = Zeroizing::new(format!("v1.{}.", identity.device.device_id));
        encoded.reserve(44);
        URL_SAFE_NO_PAD.encode_string(raw.as_ref(), &mut encoded);
        Ok((identity, encoded))
    }

    /// Treat malformed data as an error so a failed read cannot rotate a trusted key.
    pub fn restore(credential: String) -> anyhow::Result<Self> {
        let encoded = Zeroizing::new(credential);
        let (id, body) = encoded
            .strip_prefix("v1.")
            .and_then(|rest| rest.split_once('.'))
            .ok_or(Problem::Identity)?;
        let id = Uuid::parse_str(id).map_err(|_| Problem::Identity)?;
        let mut raw = Zeroizing::new([0u8; 32]);
        anyhow::ensure!(
            !id.is_nil()
                && URL_SAFE_NO_PAD.decode_slice(body, raw.as_mut()) == Ok(raw.len())
                && raw.iter().any(|b| *b != 0),
            Problem::Identity
        );
        Ok(Self::for_host(id, raw.as_ref())?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_credential_restores_both_cloud_endpoints_and_device_id() {
        let (original, secret) = Identity::mint().unwrap();
        let restored = Identity::restore(secret.to_string()).unwrap();
        assert_eq!(restored.device.device_id, original.device.device_id);
        assert_eq!(restored.device.public_key, original.device.public_key);
        assert_eq!(
            restored.device.tunnel_endpoint_id,
            original.device.tunnel_endpoint_id
        );
        assert_ne!(
            Identity::mint().unwrap().0.device.device_id,
            original.device.device_id
        );
    }

    #[test]
    fn invalid_credential_errors_never_echo_private_bytes() {
        let (identity, secret) = Identity::mint().unwrap();
        let id = identity.device.device_id;
        for damaged in [
            "v1.not-a-uuid.hidden".into(),
            secret.replace("v1.", "v2."),
            secret.replace(&id.to_string(), &Uuid::nil().to_string()),
            format!("v1.{id}.{}", URL_SAFE_NO_PAD.encode([0; 32])),
            format!("v1.{id}.hidden"),
            format!("v1.{id}.{}", URL_SAFE_NO_PAD.encode([1; 33])),
            secret[..secret.len() - 1].into(),
        ] {
            let error = Identity::restore(damaged).err().unwrap();
            assert_eq!(error.to_string(), Problem::Identity.to_string());
        }
    }
}

mod credential;
use crate::error::{Problem, Result};
use aws_lc_rs::{
    agreement::{PrivateKey, X25519},
    encoding::{AsBigEndian, Curve25519SeedBin},
};
#[cfg(not(feature = "relay"))]
use aws_lc_rs::{
    hkdf::{HKDF_SHA256, Salt},
    signature::{Ed25519KeyPair, KeyPair},
};
#[cfg(not(feature = "relay"))]
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Serialize;
#[cfg(feature = "relay")]
use std::sync::Arc;
use uuid::Uuid;

/// An app identity shared by the authenticated hub and every relay binding.
/// The host owns secure storage of the device UUID and private key.
pub struct Identity {
    pub(crate) device: Device,
    #[cfg(feature = "relay")]
    pub(crate) relay: Arc<desktop_relay::Device>,
    #[cfg(feature = "relay")]
    pub(crate) binding: Arc<tokio::sync::Mutex<()>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Device {
    device_id: Uuid,
    kind: &'static str,
    name: String,
    os: &'static str,
    public_key: String,
    pub tunnel_endpoint_id: String,
    release_channel: &'static str,
    tunnel_only: bool,
}

impl Identity {
    pub(crate) fn new() -> Result<Self> {
        Self::generate().map(|(identity, _)| identity)
    }

    fn generate() -> Result<(Self, Curve25519SeedBin<'static>)> {
        let key = PrivateKey::generate(&X25519).map_err(|_| Problem::Identity)?;
        let raw: Curve25519SeedBin = key.as_be_bytes().map_err(|_| Problem::Identity)?;
        let identity = Self::for_host(Uuid::new_v4(), raw.as_ref())?;
        Ok((identity, raw))
    }

    fn for_host(id: Uuid, secret: &[u8]) -> Result<Self> {
        let name = sysinfo::System::host_name().unwrap_or_else(|| std::env::consts::OS.into());
        Self::from_secret(id, name, secret).map_err(|_| Problem::Identity)
    }

    /// Construct on a background executor using the app's raw 32-byte X25519 secret.
    pub fn from_secret(device_id: Uuid, name: String, secret: &[u8]) -> anyhow::Result<Self> {
        anyhow::ensure!(secret.len() == 32, Problem::Identity);
        #[cfg(feature = "relay")]
        let relay = desktop_relay::Device::new(&device_id.to_string(), &name, secret)
            .map_err(|_| Problem::Identity)?;
        #[cfg(feature = "relay")]
        let (public_key, tunnel_endpoint_id) = (relay.public_key(), relay.endpoint_id());
        #[cfg(not(feature = "relay"))]
        let (public_key, tunnel_endpoint_id) = public_keys(secret)?;

        let os = match std::env::consts::OS {
            "macos" => "macOS",
            "windows" => "Windows",
            "linux" => "Linux",
            other => other,
        };
        let device = Device {
            device_id,
            kind: "app",
            name,
            os,
            public_key,
            tunnel_endpoint_id,
            release_channel: "stable",
            tunnel_only: true,
        };
        Ok(Self {
            device,
            #[cfg(feature = "relay")]
            relay: Arc::new(relay),
            #[cfg(feature = "relay")]
            binding: Arc::default(),
        })
    }
}

#[cfg(not(feature = "relay"))]
fn public_keys(secret: &[u8]) -> Result<(String, String)> {
    let key = PrivateKey::from_private_key(&X25519, secret).map_err(|_| Problem::Identity)?;
    let public_key =
        URL_SAFE_NO_PAD.encode(key.compute_public_key().map_err(|_| Problem::Identity)?);
    let prk = Salt::new(HKDF_SHA256, &[]).extract(secret);
    let mut seed = zeroize::Zeroizing::new([0u8; 32]);
    prk.expand(&[b"codevisor-tunnel-ed25519-v1"], HKDF_SHA256)
        .and_then(|okm| okm.fill(seed.as_mut()))
        .map_err(|_| Problem::Identity)?;
    let tunnel =
        Ed25519KeyPair::from_seed_unchecked(seed.as_ref()).map_err(|_| Problem::Identity)?;
    Ok((public_key, hex::encode(tunnel.public_key().as_ref())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

    #[test]
    fn restored_device_identity_survives_a_rename_and_rejects_malformed_secrets() {
        let id = Uuid::from_u128(42);
        let restore =
            |name: &str, key: &[u8]| crate::DeviceIdentity::from_secret(id, name.to_owned(), key);
        let first = restore("Original", &[13; 32]).unwrap();
        let next = restore("Renamed", &[13; 32]).unwrap();
        assert_eq!(next.device.device_id, id);
        assert_eq!(next.device.name, "Renamed");
        assert_eq!(next.device.public_key, first.device.public_key);
        assert_eq!(
            next.device.tunnel_endpoint_id,
            first.device.tunnel_endpoint_id
        );
        assert!(restore("Invalid", &[13; 31]).is_err());
        assert!(restore("Invalid", &[13; 33]).is_err());
    }

    #[test]
    fn device_advertises_the_channel_and_tunnel_public_keys_only() {
        // Independent Node crypto fixture using X25519, HKDF-SHA256 and Ed25519.
        let secret: [u8; 32] = std::array::from_fn(|i| i as u8);
        let identity = Identity::from_secret(Uuid::nil(), "Host".into(), &secret).unwrap();
        let value = serde_json::to_value(identity.device).unwrap();
        assert_eq!(
            value["publicKey"],
            "j0DFrbaPJWJK5bIU6nZ6bslNgp09e14a0bpvPiE4KF8"
        );
        assert_eq!(
            value["tunnelEndpointId"],
            "38233b85f8343bc405f4d45ac6a3693e7d2d76b54afea8fdc02f873a91bbf625"
        );
        assert_eq!(value["kind"], "app");
        assert_eq!(value["tunnelOnly"], true);
        assert!(!value.to_string().contains(&URL_SAFE_NO_PAD.encode(secret)));
    }
}

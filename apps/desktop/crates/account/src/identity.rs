use crate::error::{Problem, Result};
use aws_lc_rs::{
    agreement::{PrivateKey, X25519},
    encoding::{AsBigEndian, Curve25519SeedBin},
    hkdf::{HKDF_SHA256, Salt},
    signature::{Ed25519KeyPair, KeyPair},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Serialize;
use uuid::Uuid;

pub(crate) struct Identity {
    _channel: PrivateKey,
    _tunnel: Ed25519KeyPair,
    pub device: Device,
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
    pub fn new() -> Result<Self> {
        let key = PrivateKey::generate(&X25519).map_err(|_| Problem::Identity)?;
        let name = sysinfo::System::host_name().unwrap_or_else(|| std::env::consts::OS.into());
        Self::derive(key, Uuid::new_v4(), name)
    }
    fn derive(key: PrivateKey, device_id: Uuid, name: String) -> Result<Self> {
        let public_key =
            URL_SAFE_NO_PAD.encode(key.compute_public_key().map_err(|_| Problem::Identity)?);
        // CloudTunnelIdentity uses the same raw private key as CloudChannelCrypto.
        let raw: Curve25519SeedBin = key.as_be_bytes().map_err(|_| Problem::Identity)?;
        let prk = Salt::new(HKDF_SHA256, &[]).extract(raw.as_ref());
        let mut seed = zeroize::Zeroizing::new([0u8; 32]);
        prk.expand(&[b"codevisor-tunnel-ed25519-v1"], HKDF_SHA256)
            .and_then(|okm| okm.fill(seed.as_mut()))
            .map_err(|_| Problem::Identity)?;
        let tunnel =
            Ed25519KeyPair::from_seed_unchecked(seed.as_ref()).map_err(|_| Problem::Identity)?;
        let tunnel_endpoint_id = hex::encode(tunnel.public_key().as_ref());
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
            _channel: key,
            _tunnel: tunnel,
            device,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn device_advertises_the_channel_and_tunnel_public_keys_only() {
        // Independent Node crypto fixture using X25519, HKDF-SHA256 and Ed25519.
        let secret: [u8; 32] = std::array::from_fn(|i| i as u8);
        let key = PrivateKey::from_private_key(&X25519, &secret).unwrap();
        let identity = Identity::derive(key, Uuid::nil(), "Host".into()).unwrap();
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

use anyhow::{Result, anyhow, ensure};
use aws_lc_rs::{
    aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, UnboundKey},
    agreement::{self, PrivateKey, UnparsedPublicKey, X25519},
    hkdf::{HKDF_SHA256, Salt},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use zeroize::Zeroizing;

pub(crate) fn seed(secret: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
    derive(secret, &[], b"codevisor-tunnel-ed25519-v1")
}

fn derive(secret: &[u8], salt: &[u8], label: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
    let mut out = Zeroizing::new([0; 32]);
    Salt::new(HKDF_SHA256, salt)
        .extract(secret)
        .expand(&[label], HKDF_SHA256)?
        .fill(out.as_mut())?;
    Ok(out)
}

pub(crate) struct Cipher(LessSafeKey);

impl Cipher {
    pub fn new(app: &PrivateKey, peer: &[u8]) -> Result<(Self, String)> {
        Self::derive(app, peer, PrivateKey::generate(&X25519)?)
    }

    fn derive(app: &PrivateKey, peer: &[u8], ephemeral: PrivateKey) -> Result<(Self, String)> {
        let salt = ephemeral.compute_public_key()?;
        let mut ikm = Zeroizing::new(Vec::with_capacity(64));
        for key in [&ephemeral, app] {
            let public = UnparsedPublicKey::new(&X25519, peer);
            agreement::agree(key, public, anyhow!("Invalid machine key"), |shared| {
                ikm.extend_from_slice(shared);
                Ok(())
            })?;
        }
        let key = derive(&ikm, salt.as_ref(), b"codevisor-cloud-channel-v1")?;
        let cipher = LessSafeKey::new(UnboundKey::new(&CHACHA20_POLY1305, key.as_ref())?);
        Ok((Self(cipher), B64.encode(salt.as_ref())))
    }

    pub fn seal(&self, id: &str, seq: u64, mut data: Vec<u8>) -> Result<Vec<u8>> {
        let aad = format!("{id}|opener-to-responder|{seq}");
        self.0
            .seal_in_place_append_tag(nonce(1, seq), Aad::from(aad.as_bytes()), &mut data)?;
        Ok(data)
    }

    pub fn open(&self, id: &str, seq: u64, mut data: Vec<u8>) -> Result<Vec<u8>> {
        let aad = format!("{id}|responder-to-opener|{seq}");
        let plain = self
            .0
            .open_in_place(nonce(2, seq), Aad::from(aad.as_bytes()), &mut data)?;
        ensure!(!plain.is_empty(), "Missing channel framing");
        let size = plain.len();
        data.truncate(size);
        Ok(data)
    }
}

fn nonce(direction: u8, seq: u64) -> Nonce {
    let mut bytes = [0; 12];
    bytes[0] = direction;
    bytes[4..].copy_from_slice(&seq.to_be_bytes());
    Nonce::assume_unique_for_key(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_swift_and_typescript_channel_vector() -> Result<()> {
        let app = PrivateKey::from_private_key(&X25519, &(1..=32).collect::<Vec<_>>())?;
        let ephemeral = PrivateKey::from_private_key(&X25519, &(201..=232).collect::<Vec<_>>())?;
        let peer = B64.decode("VxR2nRFr92Q2rnS8eT0sMK0ZA8WaxSc4BcfiaYtBDDY")?;
        let (key, public) = Cipher::derive(&app, &peer, ephemeral)?;
        assert_eq!(public, "TCn0mWmF6A0kfoC3AwOCRZL_n7rXSQTqfD0r2iTlHBI");
        let ciphertext = key.seal("vector-ch", 7, b"hello vector".to_vec())?;
        assert_eq!(
            B64.encode(&ciphertext),
            "LKHxh-IFUX1K6Ay_G198V94TOcLaDyDWq_IeCQ"
        );
        assert!(key.open("vector-ch", 7, ciphertext).is_err());
        assert!(Cipher::new(&app, &[0; 32]).is_err());
        Ok(())
    }
}

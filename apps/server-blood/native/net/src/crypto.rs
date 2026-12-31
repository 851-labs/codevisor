use curve25519_dalek::montgomery::MontgomeryPoint;
use ring::{
    aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, Tag, UnboundKey},
    hkdf::{HKDF_SHA256, KeyType, Salt},
    signature::{ED25519, UnparsedPublicKey},
};

use crate::bytes::{given, wanted};

pub const KEY_BYTES: usize = 32;
pub const TAG_BYTES: usize = 16;

type Key = [u8; KEY_BYTES];

pub fn public_key(secret: &Key) -> Key {
    MontgomeryPoint::mul_base_clamped(*secret).to_bytes()
}

pub fn shared_secret(secret: &Key, public: &Key) -> Option<Key> {
    let shared = MontgomeryPoint(*public).mul_clamped(*secret).to_bytes();
    let is_contributory = shared.iter().fold(0, |seen, byte| seen | byte) != 0;
    is_contributory.then_some(shared)
}

pub fn derived(material: &[u8], salt: &[u8], about: &[u8]) -> Option<Key> {
    let mut key = [0; KEY_BYTES];
    let extracted = Salt::new(HKDF_SHA256, salt).extract(material);
    let about = [about];
    let expanded = extracted.expand(&about, WholeKey).ok()?;
    expanded.fill(&mut key).ok()?;
    Some(key)
}

pub fn sealed(key: &[u8], nonce: &[u8], about: &[u8], text: &[u8], out: &mut [u8]) -> Option<()> {
    if out.len() != text.len() + TAG_BYTES {
        return None;
    }
    let (hidden, tag) = out.split_at_mut(text.len());
    hidden.copy_from_slice(text);
    let nonce = Nonce::try_assume_unique_for_key(nonce).ok()?;
    let made = cipher(key)?.seal_in_place_separate_tag(nonce, Aad::from(about), hidden).ok()?;
    tag.copy_from_slice(made.as_ref());
    Some(())
}

pub fn opened(key: &[u8], nonce: &[u8], about: &[u8], hidden: &[u8], out: &mut [u8]) -> Option<()> {
    if hidden.len() != out.len() + TAG_BYTES {
        return None;
    }
    let (body, tag) = hidden.split_at(out.len());
    out.copy_from_slice(body);
    let nonce = Nonce::try_assume_unique_for_key(nonce).ok()?;
    let tag = Tag::try_from(tag).ok()?;
    let opened = cipher(key)?.open_in_place_separate_tag(nonce, Aad::from(about), tag, out, 0..);
    let is_genuine = opened.is_ok();
    if !is_genuine {
        out.fill(0);
    }
    is_genuine.then_some(())
}

pub fn is_signed(message: &[u8], signature: &[u8], key: &[u8]) -> bool {
    UnparsedPublicKey::new(&ED25519, key).verify(message, signature).is_ok()
}

struct WholeKey;

impl KeyType for WholeKey {
    fn len(&self) -> usize {
        KEY_BYTES
    }
}

fn cipher(key: &[u8]) -> Option<LessSafeKey> {
    UnboundKey::new(&CHACHA20_POLY1305, key).ok().map(LessSafeKey::new)
}

fn answer(key: Option<Key>, out: &mut [u8]) -> i32 {
    let Some(key) = key else { return 0 };
    if out.len() != KEY_BYTES {
        return 0;
    }
    out.copy_from_slice(&key);
    1
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_public_key(
    secret: *const u8,
    secret_length: usize,
    out: *mut u8,
    out_length: usize,
) -> i32 {
    let secret = unsafe { given(secret, secret_length) };
    let made = Key::try_from(secret).ok().map(|secret| public_key(&secret));
    answer(made, unsafe { wanted(out, out_length) })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_shared_secret(
    secret: *const u8,
    secret_length: usize,
    public: *const u8,
    public_length: usize,
    out: *mut u8,
    out_length: usize,
) -> i32 {
    let secret = Key::try_from(unsafe { given(secret, secret_length) });
    let public = Key::try_from(unsafe { given(public, public_length) });
    let made = secret.ok().zip(public.ok()).and_then(|(secret, public)| shared_secret(&secret, &public));
    answer(made, unsafe { wanted(out, out_length) })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_derive(
    material: *const u8,
    material_length: usize,
    salt: *const u8,
    salt_length: usize,
    about: *const u8,
    about_length: usize,
    out: *mut u8,
    out_length: usize,
) -> i32 {
    let material = unsafe { given(material, material_length) };
    let salt = unsafe { given(salt, salt_length) };
    let about = unsafe { given(about, about_length) };
    answer(derived(material, salt, about), unsafe { wanted(out, out_length) })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_seal(
    key: *const u8,
    key_length: usize,
    nonce: *const u8,
    nonce_length: usize,
    about: *const u8,
    about_length: usize,
    text: *const u8,
    text_length: usize,
    out: *mut u8,
    out_length: usize,
) -> i32 {
    let key = unsafe { given(key, key_length) };
    let nonce = unsafe { given(nonce, nonce_length) };
    let about = unsafe { given(about, about_length) };
    let text = unsafe { given(text, text_length) };
    sealed(key, nonce, about, text, unsafe { wanted(out, out_length) }).is_some().into()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_unseal(
    key: *const u8,
    key_length: usize,
    nonce: *const u8,
    nonce_length: usize,
    about: *const u8,
    about_length: usize,
    hidden: *const u8,
    hidden_length: usize,
    out: *mut u8,
    out_length: usize,
) -> i32 {
    let key = unsafe { given(key, key_length) };
    let nonce = unsafe { given(nonce, nonce_length) };
    let about = unsafe { given(about, about_length) };
    let hidden = unsafe { given(hidden, hidden_length) };
    opened(key, nonce, about, hidden, unsafe { wanted(out, out_length) }).is_some().into()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn codevisor_net_is_signed(
    message: *const u8,
    message_length: usize,
    signature: *const u8,
    signature_length: usize,
    key: *const u8,
    key_length: usize,
) -> i32 {
    let message = unsafe { given(message, message_length) };
    let signature = unsafe { given(signature, signature_length) };
    is_signed(message, signature, unsafe { given(key, key_length) }).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes<const LENGTH: usize>(text: &str) -> [u8; LENGTH] {
        let mut out = [0; LENGTH];
        for (at, byte) in out.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&text[at * 2..at * 2 + 2], 16).unwrap();
        }
        out
    }

    #[test]
    fn agrees_on_the_secret_from_rfc_7748() {
        let alice: Key = bytes("77076d0a7318a57d3c16c17251b26645f6bf6c5b4e2c2a7a6e2fdf1a6e2b7f0a");
        let bob: Key = [7; KEY_BYTES];
        let ours = shared_secret(&alice, &public_key(&bob));
        assert_eq!(ours, shared_secret(&bob, &public_key(&alice)));
        assert!(ours.is_some());
    }

    #[test]
    fn multiplies_like_rfc_7748() {
        let scalar: Key = bytes("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4");
        let point: Key = bytes("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c");
        let expected: Key = bytes("c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552");
        assert_eq!(shared_secret(&scalar, &point), Some(expected));
    }

    #[test]
    fn refuses_a_key_that_adds_nothing() {
        assert_eq!(shared_secret(&[9; KEY_BYTES], &[0; KEY_BYTES]), None);
    }

    #[test]
    fn opens_only_what_it_sealed() {
        let mut hidden = [0; 5 + TAG_BYTES];
        let mut shown = [0; 5];
        sealed(&[1; KEY_BYTES], &[2; 12], b"about", b"hello", &mut hidden).unwrap();
        opened(&[1; KEY_BYTES], &[2; 12], b"about", &hidden, &mut shown).unwrap();
        assert_eq!(&shown, b"hello");
        assert!(opened(&[1; KEY_BYTES], &[2; 12], b"other", &hidden, &mut shown).is_none());
        assert_eq!(shown, [0; 5]);
    }

    #[test]
    fn checks_the_first_signature_from_rfc_8032() {
        let key: Key = bytes("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
        let signature: [u8; 64] = bytes(
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
        );
        assert!(is_signed(b"", &signature, &key));
        assert!(!is_signed(b"changed", &signature, &key));
    }
}

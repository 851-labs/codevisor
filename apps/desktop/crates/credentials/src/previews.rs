use super::{Operation, Secret, Store};
use anyhow::{Context, Result, anyhow};
use aws_lc_rs::{
    aead::{AES_256_GCM, Aad, NONCE_LEN, Nonce, RandomizedNonceKey},
    rand,
};
use zeroize::Zeroizing;

const DOMAIN: &[u8] = b"Codevisor Rust Alpha transcript previews v1";

pub struct PreviewCipher(RandomizedNonceKey);

impl Store {
    pub async fn preview_cipher(
        &self,
        provision: impl FnOnce() -> Result<()>,
    ) -> Result<PreviewCipher> {
        let name = self.profile.previews()?;
        let key = match self.execute(name, Operation::Get).await? {
            Some(key) => key,
            None => {
                let mut key = Secret::new(vec![0; AES_256_GCM.key_len()]);
                rand::fill(&mut key).map_err(|_| anyhow!("Could not generate a preview key"))?;
                provision()?;
                self.execute(self.profile.previews()?, Operation::Set(key))
                    .await?;
                self.execute(self.profile.previews()?, Operation::Get)
                    .await?
                    .context("The preview key was not saved")?
            }
        };
        RandomizedNonceKey::new(&AES_256_GCM, &key)
            .map(PreviewCipher)
            .map_err(|_| anyhow!("Invalid preview key"))
    }

    pub async fn delete_preview_key(&self) -> Result<()> {
        self.execute(self.profile.previews()?, Operation::Delete)
            .await?;
        Ok(())
    }
}

impl PreviewCipher {
    pub fn seal(&self, mut bytes: Vec<u8>) -> Result<Vec<u8>> {
        let nonce = self
            .0
            .seal_in_place_append_tag(Aad::from(DOMAIN), &mut bytes)
            .map_err(|_| anyhow!("Could not protect chat previews"))?;
        bytes.extend_from_slice(nonce.as_ref());
        Ok(bytes)
    }

    pub fn open(&self, bytes: Vec<u8>) -> Result<Zeroizing<Vec<u8>>> {
        let mut bytes = Zeroizing::new(bytes);
        let index = bytes
            .len()
            .checked_sub(NONCE_LEN)
            .context("Incomplete chat previews")?;
        let (data, nonce) = bytes.split_at_mut(index);
        let nonce = Nonce::try_assume_unique_for_key(nonce)
            .map_err(|_| anyhow!("Invalid preview nonce"))?;
        let len = self
            .0
            .open_in_place(nonce, Aad::from(DOMAIN), data)
            .map_err(|_| anyhow!("Could not verify chat previews"))?
            .len();
        bytes.truncate(len);
        Ok(bytes)
    }
}

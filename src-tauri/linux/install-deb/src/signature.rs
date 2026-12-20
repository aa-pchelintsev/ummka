//! Shared by the privileged installer and the APT release check.
use crate::Failure;
use base64::prelude::*;
use minisign_verify::{PublicKey, Signature};
use std::{
    fs::File,
    io::{Read, Seek},
};

pub fn release_key() -> String {
    let config: serde_json::Value = serde_json::from_str(include_str!("../../../tauri.conf.json"))
        .expect("bundled Tauri configuration");
    config["plugins"]["updater"]["pubkey"]
        .as_str()
        .expect("updater key")
        .to_owned()
}

fn decode(encoded: &str) -> Result<String, Failure> {
    String::from_utf8(
        BASE64_STANDARD
            .decode(encoded)
            .map_err(|_| Failure::InvalidSignature)?,
    )
    .map_err(|_| Failure::InvalidSignature)
}

pub fn verify(file: &mut File, key: &str, signature: &str, version: &str) -> Result<(), Failure> {
    let key = PublicKey::decode(&decode(key)?).map_err(|_| Failure::InvalidSignature)?;
    let signature =
        Signature::decode(&decode(signature)?).map_err(|_| Failure::InvalidSignature)?;
    let mut verifier = key
        .verify_stream(&signature)
        .map_err(|_| Failure::InvalidSignature)?;
    file.rewind()?;
    let mut buffer = [0; 65536];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        verifier.update(&buffer[..n]);
    }
    verifier.finalize().map_err(|_| Failure::InvalidSignature)?;

    // Only the verified Minisign comment binds the release version to the bytes.
    let signed = signature
        .trusted_comment()
        .split('\t')
        .find_map(|field| field.strip_prefix("version:"))
        .ok_or(Failure::InvalidPackage)?;
    if signed.strip_prefix('v').unwrap_or(signed) != version {
        return Err(Failure::InvalidPackage);
    }
    Ok(())
}

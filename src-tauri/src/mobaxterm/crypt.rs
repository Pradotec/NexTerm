//! MobaXterm password decryption, for importing a user's own saved sessions.
//!
//! MobaXterm (Personal) stores session passwords in two ways, both reverse
//! engineered publicly (HyperSine/how-does-MobaXterm-encrypt-password):
//!
//! * **Master-password set** — AES-256-CFB8. The key is the first 32 bytes of
//!   `SHA-512(master_password)`; the IV is `AES-256-ECB(key, 0x00*16)`; the
//!   stored value is base64. The same key encrypts every entry (host and user
//!   are not part of the key). This is the only mode that can be decrypted on a
//!   different machine, so it is the one the importer relies on.
//! * **No master password** — a custom substitution cipher whose key is derived
//!   from the *original* Windows user and computer name (for `[Passwords]`) or
//!   from the registry `SessionP` seed (for `[Credentials]`). It can only be
//!   decrypted on the machine that wrote it; [`decrypt_substitution`] implements
//!   it for completeness and same-machine imports.
//!
//! Decrypted secrets are returned to the caller to be put straight into the OS
//! credential vault; they are never logged. No real secret ever appears in this
//! file: the tests use only the public reference vectors and dummy values.

use aes::cipher::generic_array::GenericArray;
use aes::cipher::{BlockEncrypt, KeyInit};
use aes::Aes256;
use base64::Engine;
use sha2::{Digest, Sha512};

/// The 64-character alphabet MobaXterm's substitution cipher works over.
const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn aes256(key: &[u8; 32]) -> Aes256 {
    Aes256::new(GenericArray::from_slice(key))
}

fn encrypt_block(cipher: &Aes256, block: &[u8; 16]) -> [u8; 16] {
    let mut b = *block;
    let ga = GenericArray::from_mut_slice(&mut b);
    cipher.encrypt_block(ga);
    b
}

/// Derives the AES key and IV for master-password mode.
fn master_key_iv(master_password: &str) -> ([u8; 32], [u8; 16]) {
    let digest = Sha512::digest(master_password.as_bytes());
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest[..32]);
    let iv = encrypt_block(&aes256(&key), &[0u8; 16]);
    (key, iv)
}

/// AES-256-CFB8 decryption (8-bit feedback), the length-preserving mode
/// MobaXterm uses. No padding.
fn cfb8_decrypt(key: &[u8; 32], iv: &[u8; 16], data: &[u8]) -> Vec<u8> {
    let cipher = aes256(key);
    let mut sr = *iv;
    let mut out = Vec::with_capacity(data.len());
    for &c in data {
        let keystream = encrypt_block(&cipher, &sr)[0];
        out.push(c ^ keystream);
        // Shift the register left by one byte and append the ciphertext byte.
        sr.copy_within(1.., 0);
        sr[15] = c;
    }
    out
}

/// AES-256-CFB8 encryption — the inverse of [`cfb8_decrypt`], used only in tests.
#[cfg(test)]
fn cfb8_encrypt(key: &[u8; 32], iv: &[u8; 16], data: &[u8]) -> Vec<u8> {
    let cipher = aes256(key);
    let mut sr = *iv;
    let mut out = Vec::with_capacity(data.len());
    for &p in data {
        let keystream = encrypt_block(&cipher, &sr)[0];
        let c = p ^ keystream;
        out.push(c);
        sr.copy_within(1.., 0);
        sr[15] = c;
    }
    out
}

/// Decrypts a base64 value stored by MobaXterm when a master password is set.
/// Returns the UTF-8 secret, or `None` if the value is not valid base64 or the
/// result is not UTF-8 (usually a wrong master password).
pub fn decrypt_master(master_password: &str, value_b64: &str) -> Option<String> {
    let data = base64::engine::general_purpose::STANDARD.decode(value_b64.trim()).ok()?;
    let (key, iv) = master_key_iv(master_password);
    let plain = cfb8_decrypt(&key, &iv, &data);
    String::from_utf8(plain).ok()
}

/// Builds the 16-byte substitution key from the four key-space strings.
fn craft_key(key_space: [&[u8]; 4]) -> [u8; 16] {
    let mut k = *b"0d5e9n1348/U2+67";
    for i in 0..16 {
        let src = key_space[(i + 1) % 4];
        if i >= src.len() {
            continue;
        }
        let c = src[i];
        if !k.contains(&c) && ALPHABET.contains(&c) {
            k[i] = c;
        }
    }
    k
}

/// Repeats `s` (doubling) until it is at least 20 bytes, like MobaXterm does.
fn grown(s: &str) -> Vec<u8> {
    let mut v = s.as_bytes().to_vec();
    if v.is_empty() {
        return v;
    }
    while v.len() < 20 {
        v.extend_from_within(..);
    }
    v
}

/// Key for a `[Passwords]` entry: needs the original machine's user and host.
pub fn passwords_key(sys_user: &str, sys_host: &str, conn_user: &str, conn_host: &str) -> [u8; 16] {
    let s1 = grown(&format!("{sys_user}{sys_host}"));
    let s2 = grown(&format!("{conn_user}{conn_host}"));
    let up1: Vec<u8> = s1.iter().map(|c| c.to_ascii_uppercase()).collect();
    let up2: Vec<u8> = s2.iter().map(|c| c.to_ascii_uppercase()).collect();
    let lo1: Vec<u8> = s1.iter().map(|c| c.to_ascii_lowercase()).collect();
    let lo2: Vec<u8> = s2.iter().map(|c| c.to_ascii_lowercase()).collect();
    craft_key([&up1, &up2, &lo1, &lo2])
}

/// Key for a `[Credentials]`/`SessionP` entry (no per-connection input).
pub fn credentials_key(session_p: &str) -> [u8; 16] {
    let s = grown(session_p);
    let up: Vec<u8> = s.iter().map(|c| c.to_ascii_uppercase()).collect();
    let lo: Vec<u8> = s.iter().map(|c| c.to_ascii_lowercase()).collect();
    craft_key([&up, &up, &lo, &lo])
}

/// Decrypts a substitution-cipher value (no-master mode) given its 16-byte key.
/// Junk characters outside the key are dropped first. Returns `None` on an odd
/// count or non-UTF-8 result.
pub fn decrypt_substitution(key: &[u8; 16], value: &str) -> Option<String> {
    let kept: Vec<u8> = value.bytes().filter(|b| key.contains(b)).collect();
    if kept.len() % 2 != 0 {
        return None;
    }
    let mut w = *key;
    let mut out = Vec::with_capacity(kept.len() / 2);
    for pair in kept.chunks_exact(2) {
        let low = w.iter().position(|&c| c == pair[0])? as u8;
        w.rotate_right(1);
        let high = w.iter().position(|&c| c == pair[1])? as u8;
        w.rotate_right(1);
        out.push(16 * high + low);
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    // Deterministic inverse of `decrypt_substitution`, for round-trip tests only.
    fn encrypt_substitution_noiseless(key: &[u8; 16], plain: &[u8]) -> String {
        let mut w = *key;
        let mut out = String::with_capacity(plain.len() * 2);
        for &byte in plain {
            out.push(w[(byte & 0x0f) as usize] as char);
            w.rotate_right(1);
            out.push(w[(byte >> 4) as usize] as char);
            w.rotate_right(1);
        }
        out
    }

    // Every test below builds its own ciphertext from a dummy value: no captured
    // password, master password or reference vector appears in this file.

    #[test]
    fn master_mode_round_trips_utf8() {
        let (key, iv) = master_key_iv("example-master");
        let secret = "café-\u{1f600}".as_bytes();
        let ct = cfb8_encrypt(&key, &iv, secret);
        let b64 = base64::engine::general_purpose::STANDARD.encode(&ct);
        assert_eq!(decrypt_master("example-master", &b64).as_deref(), Some("café-\u{1f600}"));
    }

    #[test]
    fn wrong_master_does_not_return_the_value() {
        let (key, iv) = master_key_iv("right-master");
        let ct = cfb8_encrypt(&key, &iv, b"sample-value");
        let b64 = base64::engine::general_purpose::STANDARD.encode(&ct);
        assert_ne!(decrypt_master("other-master", &b64).as_deref(), Some("sample-value"));
    }

    #[test]
    fn substitution_credentials_round_trip() {
        let key = credentials_key("1234567890");
        let enc = encrypt_substitution_noiseless(&key, b"sample-value");
        assert_eq!(decrypt_substitution(&key, &enc).as_deref(), Some("sample-value"));
    }

    #[test]
    fn substitution_passwords_round_trip_ignores_noise() {
        let key = passwords_key("local-user", "local-host", "conn-user", "conn-host");
        let mut enc = encrypt_substitution_noiseless(&key, b"abc123");
        // Junk characters outside the key must be ignored by the decoder.
        let junk: String = ALPHABET.iter().filter(|c| !key.contains(c)).take(3).map(|&c| c as char).collect();
        enc = format!("{junk}{enc}{junk}");
        assert_eq!(decrypt_substitution(&key, &enc).as_deref(), Some("abc123"));
    }
}

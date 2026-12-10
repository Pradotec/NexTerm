//! SSH key generation and inspection. Private keys never cross the IPC
//! boundary: only public keys, fingerprints and file paths do.

use std::path::{Path, PathBuf};

use russh::keys::ssh_key::{LineEnding, PrivateKey};
use russh::keys::{Algorithm, EcdsaCurve, HashAlg};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone)]
pub struct KeyInfo {
    pub key_type: String,
    pub fingerprint: String,
    pub public_key: String,
    pub encrypted: bool,
}

pub fn algorithm(kind: &str, bits: Option<u32>) -> AppResult<Algorithm> {
    Ok(match kind {
        "ed25519" => Algorithm::Ed25519,
        "ecdsa-p256" => Algorithm::Ecdsa { curve: EcdsaCurve::NistP256 },
        "ecdsa-p384" => Algorithm::Ecdsa { curve: EcdsaCurve::NistP384 },
        "ecdsa-p521" => Algorithm::Ecdsa { curve: EcdsaCurve::NistP521 },
        "rsa" => {
            let b = bits.unwrap_or(4096);
            if ![2048, 3072, 4096].contains(&b) {
                return Err(AppError::Validation("RSA keys must be 2048, 3072 or 4096 bits".into()));
            }
            Algorithm::Rsa { hash: Some(HashAlg::Sha512) }
        }
        other => return Err(AppError::Validation(format!("unsupported key type '{other}'"))),
    })
}

fn info(key: &PrivateKey) -> KeyInfo {
    let public = key.public_key();
    let openssh = public.to_openssh().unwrap_or_default();
    KeyInfo {
        key_type: public.algorithm().as_str().to_string(),
        fingerprint: public.fingerprint(HashAlg::Sha256).to_string(),
        public_key: openssh,
        encrypted: key.is_encrypted(),
    }
}

/// Generates a key pair and writes it (OpenSSH format, owner-only file) to
/// `dir/<file_name>` and `dir/<file_name>.pub`.
pub fn generate(
    dir: &Path,
    file_name: &str,
    kind: &str,
    bits: Option<u32>,
    comment: &str,
    passphrase: Option<&str>,
) -> AppResult<(PathBuf, KeyInfo)> {
    crate::security::validation::validate_file_name(file_name)?;
    let alg = algorithm(kind, bits)?;
    let mut rng = rand::rng();
    let mut key = if kind == "rsa" {
        let b = bits.unwrap_or(4096) as usize;
        let kp = russh::keys::ssh_key::private::RsaKeypair::random(&mut rng, b)
            .map_err(|e| AppError::Other(format!("RSA key generation failed: {e}")))?;
        PrivateKey::from(kp)
    } else {
        PrivateKey::random(&mut rng, alg).map_err(|e| AppError::Other(format!("key generation failed: {e}")))?
    };
    key.set_comment(comment);
    let mut meta = info(&key);
    if let Some(p) = passphrase.filter(|p| !p.is_empty()) {
        key = key.encrypt(&mut rng, p).map_err(|e| AppError::Other(format!("key encryption failed: {e}")))?;
        meta.encrypted = true;
    }
    std::fs::create_dir_all(dir)?;
    restrict_dir(dir);
    let path = dir.join(file_name);
    if path.exists() {
        return Err(AppError::Conflict(format!("a key file named '{file_name}' already exists")));
    }
    let pem = key.to_openssh(LineEnding::LF).map_err(|e| AppError::Other(e.to_string()))?;
    write_private(&path, pem.as_bytes())?;
    std::fs::write(path.with_extension("pub"), format!("{}\n", meta.public_key))?;
    Ok((path, meta))
}

/// Reads the public half of an existing private key (works for encrypted keys).
pub fn inspect(path: &Path) -> AppResult<KeyInfo> {
    let data = std::fs::read_to_string(path).map_err(|e| AppError::Validation(format!("cannot read key file: {e}")))?;
    if data.contains("PuTTY-User-Key-File") {
        return Err(AppError::Validation(
            "PuTTY .ppk keys are not supported yet: convert the key to OpenSSH format with PuTTYgen".into(),
        ));
    }
    let key = PrivateKey::from_openssh(data.trim())
        .map_err(|e| AppError::Validation(format!("not an OpenSSH private key: {e}")))?;
    Ok(info(&key))
}

#[cfg(unix)]
fn write_private(path: &Path, data: &[u8]) -> AppResult<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
    f.write_all(data)?;
    Ok(())
}

#[cfg(not(unix))]
fn write_private(path: &Path, data: &[u8]) -> AppResult<()> {
    // The NexTerm data directory lives in the user's profile, which Windows
    // already restricts to the user.
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(path)?;
    f.write_all(data)?;
    Ok(())
}

fn restrict_dir(_dir: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(_dir, std::fs::Permissions::from_mode(0o700));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generate_and_inspect() {
        let dir = tempfile::tempdir().unwrap();
        let (path, k) = generate(dir.path(), "id_test", "ed25519", None, "me@test", None).unwrap();
        assert_eq!(k.key_type, "ssh-ed25519");
        assert!(k.fingerprint.starts_with("SHA256:"));
        assert!(k.public_key.starts_with("ssh-ed25519 "));
        let again = inspect(&path).unwrap();
        assert_eq!(again.fingerprint, k.fingerprint);
        assert!(!again.encrypted);
        // Never overwrite an existing key.
        assert!(generate(dir.path(), "id_test", "ed25519", None, "", None).is_err());

        let (enc, k2) = generate(dir.path(), "id_enc", "ecdsa-p256", None, "", Some("secret")).unwrap();
        assert!(k2.encrypted);
        let i2 = inspect(&enc).unwrap();
        assert!(i2.encrypted);
        assert_eq!(i2.fingerprint, k2.fingerprint);
        // Loadable by the SSH client with the passphrase.
        assert!(russh::keys::load_secret_key(&enc, Some("secret")).is_ok());
        assert!(russh::keys::load_secret_key(&enc, Some("wrong")).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert!(generate(dir.path(), "../x", "ed25519", None, "", None).is_err());
        assert!(algorithm("dsa", None).is_err());
    }
}

//! A signed application directory must stay read-only. Pi Web rotates its Next
//! preview secrets at startup, so expand each payload once into per-user storage.
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, BufReader, Read, Seek};
use std::path::{Path, PathBuf};

#[cfg(windows)]
pub const NODE: &str = "node/node.exe";
#[cfg(not(windows))]
pub const NODE: &str = "node/bin/node";

fn complete(dir: &Path) -> bool {
    [
        NODE,
        "runtime/server.cjs",
        "node_modules/@agegr/pi-web/bin/pi-web.js",
        "node_modules/@agegr/pi-web/.next/BUILD_ID",
        "node_modules/@earendil-works/pi-coding-agent/package.json",
    ]
    .iter()
    .all(|file| dir.join(file).is_file())
}

pub fn prepare(archive: &Path, cache: &Path, digest: &str) -> io::Result<PathBuf> {
    let id = format!("{}-{}", env!("CARGO_PKG_VERSION"), &digest[..16]);
    let dir = cache.join(&id);
    if fs::read_to_string(dir.join(".complete")).as_deref().ok() == Some(digest) && complete(&dir) {
        return Ok(dir);
    }
    let mut file = File::open(archive)?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    if hex::encode(hash.finalize()) != digest {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "runtime checksum mismatch",
        ));
    }
    file.rewind()?;
    // Single-instance startup: an interrupted extraction is never a runnable version.
    let stage = cache.join(format!("{id}.staging"));
    if stage.exists() {
        fs::remove_dir_all(&stage)?;
    }
    fs::create_dir_all(&stage)?;
    let mut archive = tar::Archive::new(GzDecoder::new(BufReader::new(file)));
    archive.unpack(&stage)?;
    if !complete(&stage) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "runtime payload is incomplete",
        ));
    }
    fs::write(stage.join(".complete"), digest)?;
    if dir.exists() {
        fs::remove_dir_all(&dir)?;
    }
    fs::rename(stage, &dir)?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_archive_is_rejected_before_extraction() {
        let dir = std::env::temp_dir().join(format!("pi-archive-{}", std::process::id()));
        let error = prepare(Path::new("Cargo.toml"), &dir, &"0".repeat(64)).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(!dir.exists());
    }

    #[test]
    #[ignore = "requires npm run runtime:prepare"]
    fn unpack_distribution() {
        let manifest: serde_json::Value =
            serde_json::from_slice(&fs::read("payload/versions.json").unwrap()).unwrap();
        let digest = manifest["sha256"].as_str().unwrap();
        let cache = std::path::PathBuf::from(
            std::env::var_os("PI_DESKTOP_SMOKE_DIR").expect("use npm run runtime:smoke"),
        );
        let archive = Path::new("payload/runtime.tar.gz");
        let path = prepare(archive, &cache, digest).unwrap();
        assert_eq!(
            prepare(Path::new("does-not-exist"), &cache, digest).unwrap(),
            path
        );
        fs::write(
            cache.join("smoke-root"),
            path.file_name().unwrap().to_str().unwrap(),
        )
        .unwrap();
    }
}

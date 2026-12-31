//! Select release metadata only. A matching signature *file* is not a verified signature.
use semver::Version;
use serde_json::Value;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

pub(super) type Result<T> = std::result::Result<T, &'static str>;
pub(super) const INVALID: &str =
    "GitHub returned incomplete or invalid release details. Try again later.";
const DOWNLOADS: &str = "https://github.com/hydropump5/pi-desktop/releases/download";
const PACKAGE_LIMIT: u64 = 320 * 1024 * 1024;
const SIGNATURE_LIMIT: u64 = 16 * 1024;

#[derive(Clone, Copy)]
pub(super) struct Target {
    installer: &'static str,
    package: &'static str,
    bundle: &'static str,
}

pub(super) fn target(os: &str, arch: &str) -> Result<Target> {
    // The public installer names follow packaging/artifacts.mjs. A DMG is never an update package.
    let (installer, bundle) = match (os, arch) {
        ("windows", "x86_64") => ("windows-x64-setup.exe", "windows-x86_64-nsis"),
        ("macos", "aarch64") => ("macos-arm64.dmg", "darwin-aarch64-app"),
        ("linux", "x86_64") => ("linux-x64.AppImage", "linux-x86_64-appimage"),
        _ => return Err("No release channel supports this operating system and architecture."),
    };
    let package = if os == "macos" {
        "macos-arm64.app.tar.gz"
    } else {
        installer
    };
    Ok(Target {
        installer,
        package,
        bundle,
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Offer {
    pub version: Version,
    // None is the normal manual-only release. Never persist an unverified candidate.
    pub candidate: Option<Box<Candidate>>,
}

// Compare the whole offer on refresh, not just the version: assets can be replaced under a tag.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Candidate {
    pub release_id: u64,
    pub bundle: &'static str,
    pub package: Asset,
    pub signature: Asset,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Asset {
    pub id: u64,
    pub size: u64,
    pub sha256: [u8; 32],
    pub url: String,
}

fn unique<'a>(assets: &'a [Value], name: &str) -> Result<Option<&'a Value>> {
    let mut matches = assets.iter().filter(|a| a["name"] == name);
    let first = matches.next();
    if matches.next().is_some() {
        return Err(INVALID);
    }
    Ok(first)
}

fn id(item: &Value) -> Result<u64> {
    item["id"].as_u64().filter(|&n| n != 0).ok_or(INVALID)
}

fn pin(
    asset: &Value,
    version: &Version,
    name: &str,
    sizes: std::ops::RangeInclusive<u64>,
) -> Result<Asset> {
    if asset["state"] != "uploaded" {
        return Err(INVALID);
    }
    let size = asset["size"]
        .as_u64()
        .filter(|n| sizes.contains(n))
        .ok_or(INVALID)?;
    let digest = asset["digest"]
        .as_str()
        .and_then(|s| s.strip_prefix("sha256:"))
        .ok_or(INVALID)?;
    let mut sha256 = [0; 32];
    hex::decode_to_slice(digest, &mut sha256).map_err(|_| INVALID)?;
    Ok(Asset {
        id: id(asset)?,
        size,
        sha256,
        // Only local names and a parsed stable version, never a URL from GitHub JSON.
        url: format!("{DOWNLOADS}/v{version}/{name}"),
    })
}

pub(super) fn select(
    release: &Value,
    installed: &Version,
    target: Target,
) -> Result<Option<Offer>> {
    if release["draft"] != false || release["prerelease"] != false {
        return Err(INVALID);
    }
    let published = release["published_at"].as_str().ok_or(INVALID)?;
    OffsetDateTime::parse(published, &Rfc3339).map_err(|_| INVALID)?;
    let tag = release["tag_name"]
        .as_str()
        .and_then(|s| s.strip_prefix('v'))
        .ok_or(INVALID)?;
    let version = Version::parse(tag).map_err(|_| INVALID)?;
    if !version.pre.is_empty() || !version.build.is_empty() || tag != version.to_string() {
        return Err(INVALID);
    }
    if version <= *installed {
        return Ok(None);
    }

    let assets = release["assets"].as_array().ok_or(INVALID)?;
    let name = format!("Pi-Desktop_{version}_{}", target.installer);
    let installer = unique(assets, &name)?
        .filter(|a| a["state"] == "uploaded" && a["size"].as_u64().is_some_and(|n| n >= 512))
        .ok_or("The latest release has no complete installer for this platform.")?;

    let package_name = format!("Pi-Desktop_{version}_{}", target.package);
    let signature_name = format!("{package_name}.sig");
    let candidate = if let Some(signature) = unique(assets, &signature_name)? {
        let package = if name == package_name {
            installer
        } else {
            unique(assets, &package_name)?.ok_or(INVALID)?
        };
        let package = pin(package, &version, &package_name, 512..=PACKAGE_LIMIT)?;
        let signature = pin(signature, &version, &signature_name, 1..=SIGNATURE_LIMIT)?;
        if package.id == signature.id {
            return Err(INVALID);
        }
        Some(Box::new(Candidate {
            release_id: id(release)?,
            bundle: target.bundle,
            package,
            signature,
        }))
    } else {
        None
    };
    Ok(Some(Offer { version, candidate }))
}

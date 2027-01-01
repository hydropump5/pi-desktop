//! Only the native shell chooses a source and holds the verified bytes. Downloading never installs.
use super::{offer::Asset, Offer, Result};
use reqwest::{redirect::Policy, Client, StatusCode, Url};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use tauri::AppHandle;

pub(super) const TARGET: &str = "windows-x86_64-nsis";
const NETWORK: &str = "Download interrupted. Check your connection and check for updates again.";
pub(super) const CHANGED: &str = "The release changed or was withdrawn. Check for updates again.";
const INVALID: &str =
    "Update verification failed. Do not install this download. Check for updates again.";

// Only packaged Windows x64 NSIS clients can transfer updates. No plugin permissions for webviews.
#[cfg(all(windows, target_arch = "x86_64"))]
pub(super) fn enable(app: &AppHandle) -> bool {
    cfg!(feature = "custom-protocol")
        && matches!(
            tauri::utils::platform::bundle_type(),
            Some(tauri::utils::config::BundleType::Nsis)
        )
        && windows_version::OsVersion::current().major >= 10
        && app
            .plugin(tauri_plugin_updater::Builder::new().build())
            .is_ok()
}

#[cfg(not(all(windows, target_arch = "x86_64")))]
pub(super) fn enable(_: &AppHandle) -> bool {
    false
}

fn release_asset(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("release-assets.githubusercontent.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && url.path().starts_with("/github-production-release-asset/")
}

fn client() -> Result<Client> {
    Client::builder()
        .user_agent("Pi-Desktop")
        .https_only(true)
        .referer(false)
        .redirect(Policy::custom(|attempt| {
            // One hop from the locally constructed tag URL. Never print a signed CDN URL.
            if attempt.previous().len() == 1 && release_asset(attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .connect_timeout(Duration::from_secs(12))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|_| NETWORK)
}

async fn fetch(client: &Client, asset: &Asset, mut progress: impl FnMut(u64)) -> Result<Vec<u8>> {
    let mut response = client.get(&asset.url).send().await.map_err(|_| NETWORK)?;
    if response.status() != StatusCode::OK {
        return Err(match response.status() {
            StatusCode::NOT_FOUND | StatusCode::GONE => CHANGED,
            StatusCode::TOO_MANY_REQUESTS => "GitHub rate limit reached. Try again in an hour.",
            _ => NETWORK,
        });
    }
    if response.content_length().is_some_and(|n| n != asset.size) {
        return Err(INVALID);
    }
    // offer::select capped the signed pair independently. Enforce those exact bounds even
    // without Content-Length, and never write untrusted bytes to an executable file.
    let mut bytes = Vec::new();
    bytes
        .try_reserve_exact(asset.size as usize)
        .map_err(|_| "Not enough memory to download the update.")?;
    let mut hash = Sha256::new();
    let mut last = Instant::now();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if chunk.len() > asset.size as usize - bytes.len() {
            return Err(INVALID);
        }
        hash.update(&chunk);
        bytes.extend_from_slice(&chunk);
        if last.elapsed() >= Duration::from_millis(150) {
            progress(bytes.len() as u64);
            last = Instant::now();
        }
    }
    if bytes.len() as u64 != asset.size || <[u8; 32]>::from(hash.finalize()) != asset.sha256 {
        return Err(INVALID);
    }
    Ok(bytes)
}

pub(super) struct Verified {
    pub bytes: Vec<u8>,
    // Keep the authenticated signature for a separate, later install decision.
    #[cfg(all(windows, target_arch = "x86_64"))]
    pub(super) signature: String,
}

#[cfg(all(windows, target_arch = "x86_64"))]
pub(super) fn signed_update(
    app: &AppHandle,
    offer: &Offer,
    verified: &Verified,
) -> Result<tauri_plugin_updater::Update> {
    use tauri_plugin_updater::UpdaterExt;
    let candidate = offer
        .candidate
        .as_ref()
        .filter(|c| c.bundle == TARGET)
        .ok_or(INVALID)?;
    // The builder requires an HTTPS endpoint. restore_update uses only the supplied
    // metadata, not a second feed, and requires the signed version to match.
    let updater = app
        .updater_builder()
        .target(TARGET)
        .endpoints(vec![Url::parse(super::LATEST).map_err(|_| INVALID)?])
        .and_then(|builder| builder.build())
        .map_err(|_| INVALID)?;
    let metadata = serde_json::json!({
        "version": offer.version.to_string(),
        "platforms": { (TARGET): { "url": candidate.package.url, "signature": verified.signature.trim() } }
    });
    let update = updater
        .restore_update(metadata)
        .map_err(|_| INVALID)?
        .ok_or(INVALID)?;
    update.verify(&verified.bytes).map_err(|_| INVALID)?;
    Ok(update)
}

#[cfg(all(windows, target_arch = "x86_64"))]
fn verify(app: &AppHandle, offer: &Offer, signature: String, bytes: Vec<u8>) -> Result<Verified> {
    let verified = Verified { bytes, signature };
    signed_update(app, offer, &verified)?;
    Ok(verified)
}

#[cfg(not(all(windows, target_arch = "x86_64")))]
fn verify(_: &AppHandle, _: &Offer, _: String, _: Vec<u8>) -> Result<Verified> {
    Err(INVALID)
}

pub(super) async fn run(
    app: &AppHandle,
    offer: &Offer,
    mut progress: impl FnMut(Option<u64>),
) -> Result<Verified> {
    let candidate = offer
        .candidate
        .as_ref()
        .filter(|c| c.bundle == TARGET)
        .ok_or(INVALID)?;
    if super::discover(&app.package_info().version).await?.as_ref() != Some(offer) {
        return Err(CHANGED);
    }
    let client = client()?;
    let signature = String::from_utf8(fetch(&client, &candidate.signature, |_| {}).await?)
        .map_err(|_| INVALID)?;
    let bytes = fetch(&client, &candidate.package, |count| progress(Some(count))).await?;
    progress(None);
    let app = app.clone();
    let offer = offer.clone();
    tauri::async_runtime::spawn_blocking(move || verify(&app, &offer, signature, bytes))
        .await
        .map_err(|_| INVALID)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use tauri::async_runtime::block_on;

    #[test]
    fn review_needs_verified_bytes_and_drops_changed_offers() {
        use super::super::{Phase, Review, State};
        use std::sync::Arc;
        let mut state = State::default();
        assert!(state.begin_review(false).is_none());
        assert!(state.begin_review(true).is_none());
        let offer = Arc::new(Offer {
            version: semver::Version::new(1, 2, 3),
            candidate: None,
        });
        state.phase = Phase::Ready {
            offer: offer.clone(),
            verified: Arc::new(Verified {
                bytes: vec![0; 1024],
                #[cfg(all(windows, target_arch = "x86_64"))]
                signature: "private fixture".to_string(),
            }),
            review: Review::Unchecked,
        };
        let attempt = state.begin_review(false).unwrap();
        assert!(state.begin_review(true).is_none());
        #[cfg(all(windows, target_arch = "x86_64"))]
        {
            state.downloads_enabled = true;
            assert!(
                state.claim_install(&attempt).is_none(),
                "read-only review is not consent"
            );
        }
        assert_eq!(state.view()["transfer"]["reviewing"], true);
        state.finish_review(&Arc::new((*offer).clone()), Err(CHANGED));
        assert_eq!(state.view()["transfer"]["reviewing"], true);
        state.finish_review(&attempt, Ok("busy"));
        let view = state.view();
        assert_eq!(view["transfer"]["review"], "busy");
        assert!(!view.to_string().contains("private fixture"));
        assert!(state.begin_review(true).is_some());
        #[cfg(all(windows, target_arch = "x86_64"))]
        {
            assert!(state.claim_install(&Arc::new((*offer).clone())).is_none());
            assert!(state.claim_install(&attempt).is_some());
            assert!(state.claim_install(&attempt).is_none());
            state.discard();
            assert!(!state.begin(false, 100));
            assert_eq!(state.view()["transfer"]["state"], "installing");
            state.installing = false;
        }
        state.finish_review(&attempt, Err(CHANGED));
        assert_eq!(state.view()["error"], CHANGED);
        assert!(state.begin_review(true).is_none());
        assert!(state.view().get("transfer").is_none());
    }

    #[test]
    fn only_github_release_storage_is_an_eligible_redirect() {
        let allowed = "https://release-assets.githubusercontent.com/github-production-release-asset/123/abc?sig=example";
        assert!(release_asset(&Url::parse(allowed).unwrap()));
        for invalid in [
            allowed.replace("https:", "http:"),
            allowed.replace("https://", "https://user:password@"),
            allowed.replace(".com/", ".com:8443/"),
            allowed.replace(".com/", ".com.example.org/"),
            allowed.replace("github-production-release-asset", "other"),
            format!("{allowed}#fragment"),
            "https://127.0.0.1/".to_owned(),
        ] {
            assert!(!release_asset(&Url::parse(&invalid).unwrap()));
        }
    }

    #[test]
    fn response_must_match_the_pin_even_without_length_headers() {
        // Local test transport only. The real client never allows plaintext or loopback URLs.
        let client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let download = |reply: &'static str| {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let asset = Asset {
                url: format!("http://{}/test", listener.local_addr().unwrap()),
                id: 1,
                size: 3,
                sha256: Sha256::digest(b"abc").into(),
            };
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut buffer = [0; 4096];
                assert!(stream.read(&mut buffer).unwrap() > 0);
                write!(stream, "HTTP/1.1 {reply}").unwrap();
            });
            let result = block_on(fetch(&client, &asset, |_| {}));
            server.join().unwrap();
            result
        };
        assert_eq!(download("200 OK\r\n\r\nabc").unwrap(), b"abc");
        for invalid in [
            "200 OK\r\n\r\nabd",
            "200 OK\r\n\r\nab",
            "200 OK\r\n\r\nabcd",
            "200 OK\r\nContent-Length: 4\r\n\r\nabcd",
            "200 OK\r\nContent-Length: 3\r\n\r\na",
            "206 Partial Content\r\n\r\nabc",
        ] {
            assert!(download(invalid).is_err());
        }
        assert_eq!(download("410 Gone\r\n\r\nabc"), Err(CHANGED));
    }

    #[test]
    #[ignore = "downloads the public 0.5.0 Windows installer into memory only"]
    fn live_github_asset() {
        let asset = Asset {
            id:1,
            url:"https://github.com/hydropump5/pi-desktop/releases/download/v0.5.0/Pi-Desktop_0.5.0_windows-x64-setup.exe".into(),
            size:96_111_344,
            sha256:hex::decode("c89fc88647ce378bc0da5328e9de9d9b2c744626f8cb41b061e9f392ee7ff4d5").unwrap().try_into().unwrap(),
        };
        let mut last = 0;
        let bytes = block_on(fetch(&client().unwrap(), &asset, |count| {
            assert!(count >= last && count <= asset.size);
            last = count;
        }))
        .unwrap();
        assert_eq!(bytes.len() as u64, asset.size);
    }
}

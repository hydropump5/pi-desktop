//! Discovery only. Checking cannot download, verify or install a package.
mod offer;

use offer::{select, target, Offer, Result, INVALID};
use semver::Version;
use serde_json::{json, Value};
use std::{fs, path::PathBuf, sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager};

const LATEST: &str = "https://api.github.com/repos/hydropump5/pi-desktop/releases/latest";
const LIMIT: usize = 512 * 1024;

fn network_error(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "The check timed out. Try again later."
    } else {
        "Could not reach GitHub. Check your connection and try again."
    }
}

fn status(code: u16, limited: bool) -> Result<()> {
    match code {
        200 => Ok(()),
        403 | 429 if limited || code == 429 => {
            Err("GitHub rate limit reached. Try again in an hour.")
        }
        401 | 403 | 404 => Err("No public release accessible. Check the releases page on GitHub."),
        _ => Err("GitHub could not complete the check. Try again later."),
    }
}

async fn latest() -> Result<Value> {
    let client = reqwest::Client::builder()
        .user_agent("Pi-Desktop")
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(network_error)?;
    let mut response = client.get(LATEST).send().await.map_err(network_error)?;
    status(
        response.status().as_u16(),
        response
            .headers()
            .get("x-ratelimit-remaining")
            .is_some_and(|v| v == "0"),
    )?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if body.len() + chunk.len() > LIMIT {
            return Err(INVALID);
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| INVALID)
}

fn simulated() -> bool {
    #[cfg(not(feature = "custom-protocol"))]
    {
        std::env::var("PI_DESKTOP_TEST_UPDATES").as_deref() == Ok("1")
    }
    #[cfg(feature = "custom-protocol")]
    {
        false
    }
}

async fn discover(installed: &Version) -> Result<Option<Offer>> {
    let platform = target(std::env::consts::OS, std::env::consts::ARCH)?;
    #[cfg(not(feature = "custom-protocol"))]
    if simulated() {
        return select(
            &serde_json::from_str(include_str!("../../tests/fixtures/latest.json"))
                .map_err(|_| INVALID)?,
            installed,
            platform,
        );
    }
    select(&latest().await?, installed, platform)
}

// Only a successful check in this process can carry an offer. A cached version
// is useful for the badge, but is never enough to reconstruct a candidate.
#[derive(Default)]
enum Phase {
    #[default]
    Idle,
    Cached(Option<Version>),
    Checking(Option<Version>),
    Current,
    Available(Offer),
    Failed {
        previous: Option<Version>,
        message: &'static str,
    },
}

impl Phase {
    fn available(&self) -> Option<&Version> {
        match self {
            Self::Idle | Self::Current => None,
            Self::Available(offer) => Some(&offer.version),
            Self::Cached(last) | Self::Checking(last) | Self::Failed { previous: last, .. } => {
                last.as_ref()
            }
        }
    }
}

#[derive(Default)]
struct State {
    automatic: bool,
    attempted: i64,
    checked: Option<i64>,
    phase: Phase,
    save_failed: bool,
}

fn now() -> i64 {
    time::OffsetDateTime::now_utc().unix_timestamp()
}

fn path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    Some(dir.join(if simulated() {
        "updates-test.json"
    } else {
        "updates.json"
    }))
}

impl State {
    fn load(data: &Value, installed: &Version) -> Self {
        let preferences = Self {
            automatic: data["automatic"] == true,
            ..Self::default()
        };
        if data["private"] == true || data["installed"] != installed.to_string() {
            return preferences;
        }
        Self {
            phase: Phase::Cached(
                data["available"]
                    .as_str()
                    .and_then(|v| Version::parse(v).ok())
                    .filter(|v| v > installed && v.pre.is_empty() && v.build.is_empty()),
            ),
            attempted: data["attempted"].as_i64().unwrap_or_default(),
            checked: data["checked"].as_i64(),
            ..preferences
        }
    }

    fn preferences(&self, installed: &Version) -> Value {
        json!({
            "installed":installed.to_string(),
            "available":self.phase.available().map(ToString::to_string),
            "automatic":self.automatic,"attempted":self.attempted,"checked":self.checked
        })
    }

    fn view(&self) -> Value {
        let error = match &self.phase {
            Phase::Failed { message, .. } => Some(*message),
            _ => None,
        };
        json!({"automatic":self.automatic,"checking":matches!(self.phase, Phase::Checking(_)),
            "checked":self.checked, "available":self.phase.available().map(ToString::to_string),
            "error":error, "saveFailed":self.save_failed,"simulated":simulated()})
    }

    fn save(&mut self, app: &AppHandle) {
        let data = self.preferences(&app.package_info().version);
        self.save_failed = path(app)
            .and_then(|file| {
                fs::create_dir_all(file.parent()?).ok()?;
                fs::write(file, data.to_string()).ok()
            })
            .is_none();
    }

    fn begin(&mut self, startup: bool, time: i64) -> bool {
        let elapsed = time.saturating_sub(self.attempted);
        if matches!(self.phase, Phase::Checking(_))
            || (startup && (!self.automatic || (0..21600).contains(&elapsed)))
        {
            return false;
        }
        self.phase = Phase::Checking(self.phase.available().cloned());
        self.attempted = time;
        true
    }

    fn finish(&mut self, result: Result<Option<Offer>>, time: i64) {
        let Phase::Checking(previous) = &self.phase else {
            return;
        };
        self.phase = match result {
            Ok(offer) => {
                self.checked = Some(time);
                offer.map_or(Phase::Current, Phase::Available)
            }
            Err(message) => Phase::Failed {
                previous: previous.clone(),
                message,
            },
        };
    }
}

pub fn init(app: &AppHandle) {
    let data = path(app)
        .and_then(|p| fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null);
    app.manage(Mutex::new(State::load(&data, &app.package_info().version)));
    check(app, true);
}

// Only fixed strings, booleans, timestamps and parsed numeric versions reach local views.
pub fn render(app: &AppHandle) {
    let Some(state) = app.try_state::<Mutex<State>>() else {
        return;
    };
    let s = state.lock().unwrap();
    let data = s.view();
    let badge = s.phase.available().is_some();
    drop(s);
    if let Some(view) = app.get_webview(crate::settings::LABEL) {
        let _ = view.eval(format!("window.renderUpdates?.({data})"));
    }
    if let Some(view) = app.get_webview("desktop-strip") {
        let _ = view.eval(format!("window.updateBadge?.({badge})"));
    }
}

pub fn automatic(app: &AppHandle, enabled: bool) {
    let state = app.state::<Mutex<State>>();
    let mut s = state.lock().unwrap();
    s.automatic = enabled;
    s.save(app);
    drop(s);
    render(app);
}

pub fn check(app: &AppHandle, startup: bool) {
    let state = app.state::<Mutex<State>>();
    let mut s = state.lock().unwrap();
    if !s.begin(startup, now()) {
        return;
    }
    s.save(app);
    drop(s);
    render(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = discover(&app.package_info().version).await;
        let state = app.state::<Mutex<State>>();
        let mut s = state.lock().unwrap();
        s.finish(result, now());
        s.save(&app);
        drop(s);
        render(&app);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Value {
        serde_json::from_str(include_str!("../../tests/fixtures/latest.json")).unwrap()
    }
    fn version(s: &str) -> Version {
        Version::parse(s).unwrap()
    }

    #[test]
    fn published_installers_must_match_desktop_version_and_target() {
        let mut release = fixture();
        for (os, arch) in [
            ("windows", "x86_64"),
            ("linux", "x86_64"),
            ("macos", "aarch64"),
        ] {
            let platform = target(os, arch).unwrap();
            let offer = select(&release, &version("0.4.0"), platform)
                .unwrap()
                .unwrap();
            assert_eq!(offer.version, version("0.5.0"));
            assert!(offer.candidate.is_none());
            assert_eq!(select(&release, &version("0.5.0"), platform), Ok(None));
            assert_eq!(select(&release, &version("0.6.0"), platform), Ok(None));
        }
        assert!(target("macos", "x86_64").is_err());
        let windows = target("windows", "x86_64").unwrap();
        release["tag_name"] = json!("v0.2.10");
        let check = |r: &Value| select(r, &version("0.2.9"), windows);
        assert!(check(&release).is_err());
        release["assets"][0]["name"] = json!("Pi-Desktop_0.2.10_windows-x64-setup.exe");
        assert_eq!(check(&release).unwrap().unwrap().version, version("0.2.10"));
        release["assets"][0]["state"] = json!("starter");
        assert!(check(&release).is_err());
    }

    #[test]
    fn reject_unpublished_unstable_and_malformed_data() {
        for (field, value) in [
            ("draft", json!(true)),
            ("prerelease", json!(true)),
            ("published_at", Value::Null),
            ("published_at", json!("not a date")),
            ("tag_name", json!("v0.3.0-beta")),
            ("tag_name", json!("v0.3.0+build")),
            ("tag_name", json!("0.5.0")),
            ("tag_name", json!("bad")),
            ("assets", Value::Null),
        ] {
            let mut r = fixture();
            r[field] = value;
            assert!(select(&r, &version("0.3.0"), target("linux", "x86_64").unwrap()).is_err());
        }
        for code in [301, 401, 403, 404, 429, 500] {
            assert!(status(code, false).is_err());
        }
        assert_eq!(status(403, true), status(429, false));
    }

    fn with_pair(package: &str) -> Value {
        let mut release = fixture();
        release["id"] = json!(42);
        let assets = release["assets"].as_array_mut().unwrap();
        let name = format!("Pi-Desktop_0.5.0_{package}");
        assets.retain(|a| a["name"] != name);
        for (id, file, size) in [(11, name.clone(), 1024), (12, format!("{name}.sig"), 320)] {
            assets.push(json!({
                "name":file, "id":id, "size":size, "state":"uploaded",
                "digest":format!("sha256:{}", "ab".repeat(32)),
                "browser_download_url":"https://example.invalid/ignore-me"
            }));
        }
        release
    }

    fn windows(release: &Value) -> Result<Option<Offer>> {
        select(
            release,
            &version("0.4.0"),
            target("windows", "x86_64").unwrap(),
        )
    }

    #[test]
    fn candidates_pin_local_target_and_tag_paths_not_feed_urls() {
        for (os, arch, suffix, bundle) in [
            (
                "windows",
                "x86_64",
                "windows-x64-setup.exe",
                "windows-x86_64-nsis",
            ),
            (
                "linux",
                "x86_64",
                "linux-x64.AppImage",
                "linux-x86_64-appimage",
            ),
            (
                "macos",
                "aarch64",
                "macos-arm64.app.tar.gz",
                "darwin-aarch64-app",
            ),
        ] {
            let release = with_pair(suffix);
            let offer = select(&release, &version("0.4.0"), target(os, arch).unwrap())
                .unwrap()
                .unwrap();
            let c = offer.candidate.unwrap();
            assert_eq!((c.release_id, c.bundle), (42, bundle));
            let url = format!("https://github.com/hydropump5/pi-desktop/releases/download/v0.5.0/Pi-Desktop_0.5.0_{suffix}");
            assert_eq!(c.package.url, url);
            assert_eq!(c.signature.url, format!("{url}.sig"));
            assert_eq!(c.package.sha256, [0xab; 32]);
            assert_eq!((c.package.id, c.signature.id), (11, 12));
            assert_eq!((c.package.size, c.signature.size), (1024, 320));
        }
    }

    #[test]
    fn other_targets_and_dmg_signatures_do_not_upgrade_manual_offers() {
        let release = with_pair("macos-arm64.dmg");
        let mac = target("macos", "aarch64").unwrap();
        let check = |r: &Value| select(r, &version("0.4.0"), mac);
        assert!(check(&release).unwrap().unwrap().candidate.is_none());
        assert!(windows(&release).unwrap().unwrap().candidate.is_none());
        let mut orphan = with_pair("macos-arm64.app.tar.gz");
        orphan["assets"].as_array_mut().unwrap().remove(3);
        assert!(check(&orphan).is_err());
    }

    #[test]
    fn ambiguous_or_invalid_pairs_are_not_offers() {
        let release = with_pair("windows-x64-setup.exe");
        for index in [2, 3] {
            let mut duplicate = release.clone();
            duplicate["assets"]
                .as_array_mut()
                .unwrap()
                .push(release["assets"][index].clone());
            assert!(windows(&duplicate).is_err());
            for (key, bad) in [
                ("id", json!(0)),
                ("id", Value::Null),
                ("state", json!("starter")),
                ("size", json!(0)),
                (
                    "size",
                    json!(if index == 2 {
                        320 * 1024 * 1024 + 1
                    } else {
                        16385
                    }),
                ),
                ("digest", Value::Null),
                ("digest", json!("sha256:ab")),
                ("digest", json!(format!("sha256:{}", "zz".repeat(32)))),
                ("digest", json!(format!("sha1:{}", "ab".repeat(32)))),
            ] {
                let mut r = release.clone();
                r["assets"][index][key] = bad;
                assert!(windows(&r).is_err(), "asset {index}, field {key}");
            }
        }
        let mut r = release.clone();
        r["assets"][3]["id"] = json!(11);
        assert!(windows(&r).is_err());
        let mut r = release;
        r["id"] = Value::Null;
        assert!(windows(&r).is_err());
    }

    #[test]
    fn revalidation_distinguishes_replacements_from_unrelated_changes() {
        let release = with_pair("windows-x64-setup.exe");
        let original = windows(&release).unwrap().unwrap();
        for (path, replacement) in [
            ("/id", json!(43)),
            ("/assets/2/id", json!(13)),
            ("/assets/3/id", json!(14)),
            ("/assets/2/size", json!(1025)),
            ("/assets/3/size", json!(321)),
            (
                "/assets/2/digest",
                json!(format!("sha256:{}", "cd".repeat(32))),
            ),
            (
                "/assets/3/digest",
                json!(format!("sha256:{}", "cd".repeat(32))),
            ),
        ] {
            let mut changed = release.clone();
            *changed.pointer_mut(path).unwrap() = replacement;
            assert_ne!(windows(&changed).unwrap().unwrap(), original, "{path}");
        }
        let mut reordered = release;
        reordered["assets"].as_array_mut().unwrap().reverse();
        reordered["body"] = json!("Edited release notes");
        assert_eq!(windows(&reordered).unwrap().unwrap(), original);
    }

    #[test]
    fn candidate_is_memory_only_and_dropped_on_refresh() {
        let mut s = State::default();
        let installed = version("0.4.0");
        let release = with_pair("windows-x64-setup.exe");
        s.finish(windows(&release), 1);
        assert!(matches!(s.phase, Phase::Idle));
        assert!(s.begin(false, 10));
        s.finish(windows(&release), 11);
        assert!(matches!(
            &s.phase,
            Phase::Available(Offer {
                candidate: Some(_),
                ..
            })
        ));
        let mut saved = s.preferences(&installed);
        assert_eq!(
            saved,
            json!({"installed":"0.4.0","available":"0.5.0","automatic":false,"attempted":10,"checked":11})
        );
        assert_eq!(
            s.view(),
            json!({"automatic":false,"checking":false,"checked":11,"available":"0.5.0",
            "error":null,"saveFailed":false,"simulated":simulated()})
        );
        saved["candidate"] = release;
        let restored = State::load(&saved, &installed);
        assert!(matches!(restored.phase, Phase::Cached(Some(_))));
        assert_eq!(restored.view(), s.view());
        assert!(s.begin(false, 12));
        assert!(matches!(s.phase, Phase::Checking(Some(_))));
        assert_eq!(s.view()["checking"], true);
        s.finish(Err("offline"), 13);
        assert!(matches!(
            s.phase,
            Phase::Failed {
                previous: Some(_),
                ..
            }
        ));
        assert_eq!(s.view()["available"], "0.5.0");
        assert!(s.begin(false, 14));
        s.finish(windows(&fixture()), 15);
        assert!(matches!(
            s.phase,
            Phase::Available(Offer {
                candidate: None,
                ..
            })
        ));
    }

    #[test]
    fn anonymous_checks_ignore_private_dev_build_cache() {
        let data = json!({"installed":"0.3.0","private":true,"available":"0.4.0","checked":100000});
        let state = State::load(&data, &version("0.3.0"));
        assert!(matches!(state.phase, Phase::Idle) && state.checked.is_none());
    }

    #[test]
    #[ignore = "pipe GitHub latest release JSON into stdin for a maintainer smoke test"]
    fn live_release_metadata() {
        let release: Value = serde_json::from_reader(std::io::stdin()).unwrap();
        for (os, arch) in [
            ("windows", "x86_64"),
            ("linux", "x86_64"),
            ("macos", "aarch64"),
        ] {
            let platform = target(os, arch).unwrap();
            let latest = select(&release, &version("0.0.0"), platform)
                .unwrap()
                .unwrap();
            assert_eq!(select(&release, &latest.version, platform), Ok(None));
        }
    }

    #[test]
    fn opt_in_throttle_duplicates_and_recovery() {
        let mut s = State::default();
        assert!(!s.begin(true, 100000));
        assert!(s.begin(false, 100000));
        assert!(!s.begin(false, 100001));
        s.finish(windows(&fixture()), 100002);
        assert_eq!(s.checked, Some(100002));
        s.automatic = true;
        assert!(!s.begin(true, 100010));
        assert!(s.begin(true, 121600));
        s.finish(Err("offline"), 121601);
        assert_eq!(s.checked, Some(100002));
        assert_eq!(s.view()["available"], "0.5.0");
        assert_eq!(s.view()["error"], "offline");
        assert!(s.begin(false, 121602));
        assert!(s.view()["error"].is_null());
        s.finish(Ok(None), 121603);
        assert!(matches!(s.phase, Phase::Current));
        assert!(s.view()["available"].is_null());
    }

    #[test]
    fn preferences_survive_upgrade_but_previous_offer_does_not() {
        let data = json!({"installed":"0.4.0","available":"0.5.0","automatic":true,"checked":100000,"attempted":100000});
        let mut old = State::load(&data, &version("0.4.0"));
        assert!(old.phase.available().is_some() && !old.begin(true, 100001));
        let new = State::load(&data, &version("0.5.0"));
        assert!(new.automatic && new.checked.is_none() && matches!(new.phase, Phase::Idle));
    }
}

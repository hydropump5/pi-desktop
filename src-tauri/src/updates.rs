//! Discovery only. Never follow feed URLs or treat installer metadata as a signed offer.
use semver::Version;
use serde_json::{json, Value};
use std::{fs, path::PathBuf, sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager};

const LATEST: &str = "https://api.github.com/repos/hydropump5/pi-desktop/releases/latest";
const INVALID: &str = "GitHub returned incomplete or invalid release details. Try again later.";
const LIMIT: usize = 512 * 1024;
type Result<T> = std::result::Result<T, &'static str>;

fn target(os: &str, arch: &str) -> Result<&'static str> {
    // Match packaging/artifacts.mjs, not the raw Tauri build names.
    match (os, arch) {
        ("windows", "x86_64") => Ok("windows-x64-setup.exe"),
        ("macos", "aarch64") => Ok("macos-arm64.dmg"),
        ("linux", "x86_64") => Ok("linux-x64.AppImage"),
        _ => Err("No release channel supports this operating system and architecture."),
    }
}

fn select(release: &Value, installed: &Version, suffix: &str) -> Result<Option<Version>> {
    if release["draft"] != false
        || release["prerelease"] != false
        || !release["published_at"].is_string()
    {
        return Err(INVALID);
    }
    let tag = release["tag_name"]
        .as_str()
        .and_then(|s| s.strip_prefix('v'))
        .ok_or(INVALID)?;
    let version = Version::parse(tag).map_err(|_| INVALID)?;
    if !version.pre.is_empty() || !version.build.is_empty() {
        return Err(INVALID);
    }
    if version <= *installed {
        return Ok(None);
    }
    let name = format!("Pi-Desktop_{version}_{suffix}");
    if !release["assets"]
        .as_array()
        .ok_or(INVALID)?
        .iter()
        .any(|asset| {
            asset["name"] == name
                && asset["state"] == "uploaded"
                && asset["size"].as_u64().is_some_and(|n| n >= 512)
        })
    {
        return Err("The latest release has no complete installer for this platform.");
    }
    Ok(Some(version))
}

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
        401 | 403 | 404 => {
            Err("No public release accessible. Open GitHub and sign in to view private releases.")
        }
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

async fn discover(installed: &Version) -> Result<Option<Version>> {
    let suffix = target(std::env::consts::OS, std::env::consts::ARCH)?;
    #[cfg(not(feature = "custom-protocol"))]
    if simulated() {
        return select(
            &serde_json::from_str(include_str!("../../tests/fixtures/latest.json"))
                .map_err(|_| INVALID)?,
            installed,
            suffix,
        );
    }
    select(&latest().await?, installed, suffix)
}

#[derive(Default)]
struct State {
    automatic: bool,
    attempted: i64,
    checked: Option<i64>,
    checking: bool,
    available: Option<Version>,
    error: Option<&'static str>,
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
            available: data["available"]
                .as_str()
                .and_then(|v| Version::parse(v).ok())
                .filter(|v| v > installed && v.pre.is_empty() && v.build.is_empty()),
            attempted: data["attempted"].as_i64().unwrap_or_default(),
            checked: data["checked"].as_i64(),
            ..preferences
        }
    }

    fn save(&mut self, app: &AppHandle) {
        let data = json!({
            "installed":app.package_info().version.to_string(),
            "available":self.available.as_ref().map(ToString::to_string),
            "automatic":self.automatic,"attempted":self.attempted,"checked":self.checked
        });
        self.save_failed = path(app)
            .and_then(|file| {
                fs::create_dir_all(file.parent()?).ok()?;
                fs::write(file, data.to_string()).ok()
            })
            .is_none();
    }

    fn begin(&mut self, startup: bool, time: i64) -> bool {
        let elapsed = time.saturating_sub(self.attempted);
        if self.checking || (startup && (!self.automatic || (0..21600).contains(&elapsed))) {
            return false;
        }
        self.checking = true;
        self.attempted = time;
        self.error = None;
        true
    }

    fn finish(&mut self, result: Result<Option<Version>>) {
        self.checking = false;
        match result {
            Ok(version) => {
                self.available = version;
                self.checked = Some(now());
                self.error = None;
            }
            Err(message) => self.error = Some(message),
        }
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
    let data = json!({"automatic":s.automatic,"checking":s.checking,"checked":s.checked,
        "available":s.available.as_ref().map(ToString::to_string),"error":s.error,
        "saveFailed":s.save_failed,"simulated":simulated()});
    let badge = s.available.is_some();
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
        s.finish(result);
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
            let suffix = target(os, arch).unwrap();
            assert_eq!(
                select(&release, &version("0.3.0"), suffix),
                Ok(Some(version("0.4.0")))
            );
            assert_eq!(select(&release, &version("0.4.0"), suffix), Ok(None));
            assert_eq!(select(&release, &version("0.5.0"), suffix), Ok(None));
        }
        assert!(target("macos", "x86_64").is_err());
        let suffix = target("windows", "x86_64").unwrap();
        release["tag_name"] = json!("v0.2.10");
        let check = |r: &Value| select(r, &version("0.2.9"), suffix);
        assert!(check(&release).is_err());
        release["assets"][0]["name"] = json!(format!("Pi-Desktop_0.2.10_{suffix}"));
        assert_eq!(check(&release), Ok(Some(version("0.2.10"))));
        release["assets"][0]["state"] = json!("starter");
        assert!(check(&release).is_err());
    }

    #[test]
    fn reject_unpublished_unstable_and_malformed_data() {
        for (field, value) in [
            ("draft", json!(true)),
            ("prerelease", json!(true)),
            ("published_at", Value::Null),
            ("tag_name", json!("v0.3.0-beta")),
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

    #[test]
    fn anonymous_checks_ignore_private_dev_build_cache() {
        let data = json!({"installed":"0.3.0","private":true,"available":"0.4.0","checked":100000});
        let state = State::load(&data, &version("0.3.0"));
        assert!(state.available.is_none() && state.checked.is_none());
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
            let suffix = target(os, arch).unwrap();
            let latest = select(&release, &version("0.0.0"), suffix)
                .unwrap()
                .unwrap();
            assert_eq!(select(&release, &latest, suffix), Ok(None));
        }
    }

    #[test]
    fn opt_in_throttle_duplicates_and_recovery() {
        let mut s = State::default();
        assert!(!s.begin(true, 100000));
        assert!(s.begin(false, 100000));
        assert!(!s.begin(false, 100001));
        s.finish(Ok(Some(version("0.4.0"))));
        let last = s.checked;
        s.automatic = true;
        assert!(!s.begin(true, 100010));
        assert!(s.begin(true, 121600));
        s.finish(Err("offline"));
        assert_eq!(s.checked, last);
        assert!(s.available.is_some());
        assert!(s.begin(false, 121601));
        s.finish(Ok(None));
        assert!(s.error.is_none() && s.available.is_none());
    }

    #[test]
    fn preferences_survive_upgrade_but_previous_offer_does_not() {
        let data = json!({"installed":"0.3.0","available":"0.4.0","automatic":true,"checked":100000,"attempted":100000});
        let mut old = State::load(&data, &version("0.3.0"));
        assert!(old.available.is_some() && !old.begin(true, 100001));
        let new = State::load(&data, &version("0.4.0"));
        assert!(new.automatic && new.checked.is_none() && new.available.is_none());
    }
}

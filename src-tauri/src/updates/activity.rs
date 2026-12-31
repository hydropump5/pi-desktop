//! A point-in-time check for reasons to defer a restart, never permission to stop Pi Web.
use reqwest::{
    header::{HeaderValue, COOKIE},
    Client, StatusCode,
};
use serde_json::Value;
use std::time::Duration;

type Result<T> = std::result::Result<T, &'static str>;
pub(super) const UNKNOWN: &str = "Could not confirm whether Pi Web is idle. Try again later.";
const BUSY: &str =
    "An agent, subagent or extension may still be working. Finish active work first.";
const TERMINAL: &str =
    "Close all Pi Web terminals, including detached terminals, before restarting.";
const LIMIT: usize = 512 * 1024;

// The packaged process tree currently consists of the supervisor, launcher and Next server.
// More processes can mean a PTY, tool or background task. Fewer means the server is unhealthy.
pub(super) fn processes(count: u32) -> Result<()> {
    match count {
        3 => Ok(()),
        0..=2 => Err(UNKNOWN),
        _ => Err(
            "A terminal or background process may still be active. Finish it before restarting.",
        ),
    }
}

fn agents(data: &Value) -> Result<()> {
    for field in [
        "runningSessionIds",
        "awaitingInputSessionIds",
        "subagentsActiveSessionIds",
    ] {
        if !data[field].as_array().ok_or(UNKNOWN)?.is_empty() {
            return Err(BUSY);
        }
    }
    Ok(())
}

fn server(data: &Value) -> Result<()> {
    let server = &data["server"];
    let terminals = &server["terminals"];
    for field in ["count", "listeners", "detached", "exited"] {
        if terminals[field].as_u64().ok_or(UNKNOWN)? != 0 {
            return Err(TERMINAL);
        }
    }
    let wrappers = &server["wrappers"];
    for field in ["starting", "closing"] {
        if wrappers[field].as_u64().ok_or(UNKNOWN)? != 0 {
            return Err(BUSY);
        }
    }
    let mut alive = 0;
    for session in data["sessions"].as_array().ok_or(UNKNOWN)? {
        match session["state"].as_str() {
            Some("alive") => alive += 1,
            Some("none") => (),
            _ => return Err(UNKNOWN),
        }
        // A registered liveness provider may represent detached work. Never invoke it.
        if session["running"] != false
            || session["awaitingInput"] != false
            || session["providers"].as_u64() != Some(0)
        {
            return Err(BUSY);
        }
    }
    if wrappers["alive"].as_u64() != Some(alive) {
        return Err(UNKNOWN);
    }
    Ok(())
}

async fn read(mut response: reqwest::Response) -> Result<Value> {
    if response.status() != StatusCode::OK {
        return Err(UNKNOWN);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNKNOWN)? {
        if chunk.len() > LIMIT - bytes.len() {
            return Err(UNKNOWN);
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| UNKNOWN)
}

// The caller supplies the supervised loopback port, never a URL or identifier from Settings.
// Consume only aggregate state. No credentials, session IDs or debug payloads reach logs or UI.
pub(super) async fn check(port: u16, cookie: HeaderValue) -> Result<()> {
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|_| UNKNOWN)?;
    let get = |route: &str| {
        client
            .get(format!("http://127.0.0.1:{port}/api/agent/{route}"))
            .header(COOKIE, cookie.clone())
            .send()
    };
    agents(&read(get("running").await.map_err(|_| UNKNOWN)?).await?)?;
    server(&read(get("debug").await.map_err(|_| UNKNOWN)?).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn active_missing_or_inconsistent_snapshots_defer_a_restart() {
        assert_eq!(processes(3), Ok(()));
        for count in [0, 1, 2, 4, 12] {
            assert!(processes(count).is_err());
        }
        let idle = json!({"runningSessionIds":[],"awaitingInputSessionIds":[],"subagentsActiveSessionIds":[]});
        assert_eq!(agents(&idle), Ok(()));
        for field in idle.as_object().unwrap().keys() {
            let mut data = idle.clone();
            data[field] = json!(["session"]);
            assert_eq!(agents(&data), Err(BUSY));
            data[field] = Value::Null;
            assert_eq!(agents(&data), Err(UNKNOWN));
        }
        let idle = json!({"server":{"terminals":{"count":0,"listeners":0,"detached":0,"exited":0},"wrappers":{"starting":0,"closing":0,"alive":1}},"sessions":[{"state":"alive","running":false,"awaitingInput":false,"providers":0}]});
        assert_eq!(server(&idle), Ok(()));
        for (path, value) in [
            ("/server/terminals/count", json!(1)),
            ("/server/terminals/detached", json!(1)),
            ("/server/terminals", Value::Null),
            ("/sessions", json!([])),
            ("/sessions/0/providers", json!(1)),
            ("/sessions/0/running", json!(true)),
            ("/sessions/0/awaitingInput", json!(true)),
            ("/server/wrappers/starting", json!(1)),
            ("/server/wrappers/closing", json!(1)),
        ] {
            let mut data = idle.clone();
            *data.pointer_mut(path).unwrap() = value;
            assert!(server(&data).is_err(), "{path}");
        }
    }
}

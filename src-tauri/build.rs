fn main() {
    let bundled = std::env::var_os("CARGO_FEATURE_CUSTOM_PROTOCOL").is_some();
    if std::env::var("PROFILE").as_deref() == Ok("release") && !bundled {
        panic!("Release builds must include the bundled runtime. Use npm run build.");
    }
    if bundled {
        println!("cargo:rerun-if-changed=payload/versions.json");
        println!("cargo:rerun-if-changed=payload/runtime.tar.gz");
        let manifest = std::fs::read("payload/versions.json")
            .expect("run npm run build to prepare the bundled runtime");
        let v: serde_json::Value = serde_json::from_slice(&manifest).unwrap();
        let os = match std::env::var("CARGO_CFG_TARGET_OS").unwrap().as_str() {
            "windows" => "win32",
            "macos" => "darwin",
            "linux" => "linux",
            other => panic!("unsupported release OS: {other}"),
        };
        let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
            "x86_64" => "x64",
            "aarch64" => "arm64",
            other => panic!("unsupported release architecture: {other}"),
        };
        assert_eq!(
            v["target"],
            format!("{os}-{arch}"),
            "build on the matching host"
        );
        assert_eq!(v["desktop"], env!("CARGO_PKG_VERSION"));
        let digest = v["sha256"].as_str().unwrap();
        assert!(digest.len() == 64 && digest.bytes().all(|c| c.is_ascii_hexdigit()));
        println!("cargo:rustc-env=PI_RUNTIME_SHA256={digest}");
        for (key, field) in [("NODE", "node"), ("WEB", "piWeb"), ("SDK", "piSdk")] {
            println!(
                "cargo:rustc-env=PI_BUNDLED_{key}={}",
                v[field].as_str().unwrap()
            );
        }
        println!(
            "cargo:rustc-env=PI_RUNTIME_VERSIONS=Node {} / Pi Web {} / Pi SDK {}",
            v["node"].as_str().unwrap(),
            v["piWeb"].as_str().unwrap(),
            v["piSdk"].as_str().unwrap()
        );
    }
    tauri_build::build()
}

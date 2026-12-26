use std::{env, fs, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-changed=mobile");
    println!("cargo:rerun-if-env-changed=TAURI_ANDROID_PROJECT_PATH");
    if let Some(project) = env::var_os("TAURI_ANDROID_PROJECT_PATH").map(PathBuf::from) {
        let java = project.join("app/src/main/java/dev/pakka/gui");
        fs::create_dir_all(&java).expect("create Android source directory");
        fs::copy(
            "mobile/android/PakkaShareActivity.java",
            java.join("PakkaShareActivity.java"),
        )
        .expect("install share receiver");
        tauri_utils::build::update_android_manifest(
            "PAKKA SHARE RECEIVER",
            "application",
            include_str!("mobile/android/share-activity.xml").into(),
        )
        .expect("register share receiver");
    }
    tauri_build::build();
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        // Make Tauri's generated resource.lib available to the IPC test executable.
        println!(
            "cargo:rustc-link-search=native={}",
            env::var("OUT_DIR").unwrap()
        );
    }
}

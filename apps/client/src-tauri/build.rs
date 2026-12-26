macro_rules! commands {
    ($($name:ident($($arg:literal),*)),+ $(,)?) => {
        const COMMANDS: &[&str] = &[$(stringify!($name)),+];
    }
}
include!("src/ipc.rs");
fn main() {
    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        println!("cargo:rerun-if-changed=plugins/system_chrome/ios/SystemChromePlugin.swift");
        println!("cargo:rerun-if-changed=plugins/system_chrome/ios/Package.swift");
        tauri_utils::build::link_apple_library("SystemChrome", "plugins/system_chrome/ios");
    }
    println!("cargo:rerun-if-changed=src/ipc.rs");
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("Tauri manifest");
}

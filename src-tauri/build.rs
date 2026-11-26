fn main() {
    #[cfg(feature = "desktop")]
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["project_hub_invoke"])),
    )
    .expect("Tauri build configuration failed");
}

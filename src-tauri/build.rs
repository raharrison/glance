fn main() {
    // Tauri's build script embeds icons/icon.ico in the exe but only re-runs when tauri.conf.json or
    // the capabilities change: without this, a new icon would leave the old one in the exe
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}

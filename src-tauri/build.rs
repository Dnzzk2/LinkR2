fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/macos_native.m");
        cc::Build::new()
            .file("src/macos_native.m")
            .flag("-fobjc-arc")
            .compile("linkr2_macos_native");

        for framework in [
            "Foundation",
            "AppKit",
            "CoreText",
            "QuartzCore",
            "LocalAuthentication",
            "Security",
            "Carbon",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }

    tauri_build::build()
}

fn main() {
    println!("cargo:rerun-if-changed=native/message_text.m");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        cc::Build::new()
            .file("native/message_text.m")
            .flag("-fobjc-arc")
            .compile("rauna_message_text");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
    }
}

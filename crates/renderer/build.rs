fn main() {
    println!("cargo:rerun-if-changed=native/bridge.cpp");
    println!("cargo:rerun-if-changed=vendor/a3d/src");

    // The ESP-IDF component will compile the same bridge using CMake.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("espidf") {
        return;
    }

    cc::Build::new()
        .cpp(true)
        .std("c++17")
        .include("vendor/a3d/src")
        .file("native/bridge.cpp")
        .compile("rauna_renderer");
}

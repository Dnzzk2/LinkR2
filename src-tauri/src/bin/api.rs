//! Standalone API runner (no desktop window), e.g. for scripted checks.

fn main() {
    let port = r2_lab_desktop::api::spawn();
    println!("LinkR2 api listening on http://127.0.0.1:{port}");
    loop {
        std::thread::sleep(std::time::Duration::from_secs(3600));
    }
}

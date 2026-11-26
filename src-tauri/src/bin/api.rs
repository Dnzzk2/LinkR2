/// Standalone runner for the Rust API, so it can be exercised without a window.
#[tokio::main]
async fn main() {
    let addr = r2_lab_desktop::api::API_ADDR;
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind");
    println!("r2-lab api listening on http://{addr}");
    axum::serve(listener, r2_lab_desktop::api::router())
        .await
        .expect("serve");
}

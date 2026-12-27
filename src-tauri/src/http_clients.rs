//! No credential-bearing request follows redirects. Streams have a read idle
//! timeout instead of the short total timeout used by metadata calls.
use reqwest::{redirect::Policy, Client, ClientBuilder};
use std::{sync::OnceLock, time::Duration};

fn builder() -> ClientBuilder {
    Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .redirect(Policy::none())
}

pub(crate) fn metadata() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        builder()
            .timeout(Duration::from_secs(30))
            .build()
            .expect("HTTP client")
    })
}

pub(crate) fn transfer() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        builder()
            .read_timeout(Duration::from_secs(30))
            .build()
            .expect("transfer client")
    })
}

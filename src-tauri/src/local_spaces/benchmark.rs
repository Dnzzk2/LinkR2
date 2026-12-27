//! Run explicitly with cargo test --release --lib benchmark_directory -- --ignored --nocapture.
//! "Cold" refers to LinkR2 caches only, not the kernel's filesystem cache.
use super::*;
use std::cell::Cell;
use std::time::Instant;

thread_local! {
    pub(super) static HASHES: Cell<usize> = const { Cell::new(0) };
    pub(super) static PROBES: Cell<usize> = const { Cell::new(0) };
}

#[test]
#[ignore = "creates disposable 1k and 10k image directories"]
fn benchmark_directory() {
    let mut png = Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(32, 48)
        .write_to(&mut png, ImageFormat::Png)
        .unwrap();
    let mut bytes = png.into_inner();
    bytes.resize(16 * 1024, 0);
    for count in [1000usize, 10_000] {
        let dir = tempfile::tempdir().unwrap();
        let space = LocalSpace {
            id: format!("bench-{count}"),
            name: "Images".to_owned(),
            root_path: dir.path().to_str().unwrap().to_owned(),
            created_at: sigv4::now_iso(),
        };
        let mut index = LocalIndexFile {
            version: 1,
            ..Default::default()
        };
        for i in 0..count {
            let name = format!("image-{i:05}.png");
            bytes[16380..].copy_from_slice(&(i as u32).to_le_bytes());
            fs::write(dir.path().join(&name), &bytes).unwrap();
            index.entries.push(LocalAssetMeta {
                space_id: space.id.clone(),
                relative_path: name,
                fingerprint: Some(fingerprint_bytes(&bytes)),
                source_title: Some(format!("Photo {i}")),
                ..Default::default()
            });
        }
        write_index_unlocked(&index).unwrap();
        HASHES.set(0);
        PROBES.set(0);
        let start = Instant::now();
        let legacy = list_directory(&space, "").unwrap();
        let elapsed = start.elapsed().as_secs_f64() * 1000.;
        assert!(legacy.files.iter().all(|file| file.metadata_pending));
        eprintln!(
            "n={count} legacy_list_ms={elapsed:.2} hashes={} probes={}",
            HASHES.get(),
            PROBES.get()
        );
        let batch = legacy
            .files
            .iter()
            .take(32)
            .map(|file| RequestedFile {
                relative_path: file.relative_path.clone(),
                version: file.version.clone(),
            })
            .collect();
        let start = Instant::now();
        let first = inspect_visible(&space, batch).unwrap();
        assert_eq!(
            first
                .iter()
                .filter(|file| file.source_title.is_some())
                .count(),
            32
        );
        eprintln!(
            "n={count} legacy_first_32_ms={:.2} hashes={} probes={}",
            start.elapsed().as_secs_f64() * 1000.,
            HASHES.get(),
            PROBES.get()
        );
        // Simulate the index written by captures and verified uploads. The
        // fixture created these exact bytes, with no concurrent file writers.
        for entry in &mut index.entries {
            let path = dir.path().join(&entry.relative_path);
            let version = snapshot_version(&path, &fs::metadata(&path).unwrap()).unwrap();
            entry.verified_version = observations::identity(&version).map(str::to_owned);
        }
        write_index_unlocked(&index).unwrap();
        clear_observations();
        let mut warm_ms = Vec::new();
        for pass in 0..=10 {
            HASHES.set(0);
            PROBES.set(0);
            let start = Instant::now();
            let listing = list_directory(&space, "").unwrap();
            let elapsed = start.elapsed().as_secs_f64() * 1000.;
            assert_eq!(listing.files.len(), count);
            let matched = listing
                .files
                .iter()
                .filter(|item| item.source_title.is_some())
                .count();
            assert_eq!(matched, count);
            assert_eq!(HASHES.get(), 0);
            assert_eq!(PROBES.get(), 0);
            let json_start = Instant::now();
            let payload = serde_json::to_vec(&listing).unwrap();
            let json_ms = json_start.elapsed().as_secs_f64() * 1000.;
            if pass == 0 || pass == 10 {
                eprintln!("n={count} pass={pass} list_ms={elapsed:.2} json_ms={json_ms:.2} json_bytes={} hashes={} probes={} matched={matched}",
                    payload.len(), HASHES.get(), PROBES.get());
            }
            if pass > 0 {
                warm_ms.push(elapsed);
            }
        }
        warm_ms.sort_by(f64::total_cmp);
        eprintln!(
            "n={count} warm_median_ms={:.2} warm_p95_ms={:.2}",
            (warm_ms[4] + warm_ms[5]) / 2.,
            warm_ms[9]
        );
    }
}

//! Minimal, dependency-light ZIP (PKZIP 2.0 / Deflate / UTF-8) builder for
//! `GET /api/buckets/{bucket}/archive`. Uses `flate2` and `crc32fast` which are
//! already in the dependency tree.

use std::collections::HashSet;
use std::io::Write;

use flate2::write::DeflateEncoder;
use flate2::Compression;

struct CentralEntry {
    name: Vec<u8>,
    crc32: u32,
    compressed_size: u32,
    uncompressed_size: u32,
    local_header_offset: u32,
    method: u16,
}

pub struct ZipBuilder {
    buf: Vec<u8>,
    entries: Vec<CentralEntry>,
}

impl ZipBuilder {
    pub fn new() -> Self {
        Self {
            buf: Vec::new(),
            entries: Vec::new(),
        }
    }

    pub fn add_file(&mut self, name: &str, data: &[u8]) {
        let name_bytes = name.as_bytes().to_vec();
        let crc = crc32fast::hash(data);
        let uncompressed_size = data.len() as u32;

        // Deflate at level 6 (matching Node's fflate ZipDeflate level 6).
        // If deflate doesn't shrink (e.g. empty or already compressed), store raw
        // if smaller, or keep deflate; storing when >= uncompressed saves CPU/bytes.
        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::new(6));
        let _ = encoder.write_all(data);
        let deflated = encoder.finish().unwrap_or_default();

        let (method, payload): (u16, &[u8]) = if !data.is_empty() && deflated.len() < data.len() {
            (8u16, &deflated) // Deflate
        } else {
            (0u16, data) // Store
        };
        let compressed_size = payload.len() as u32;
        let local_header_offset = self.buf.len() as u32;

        // Local file header (30 bytes + filename)
        self.buf.extend_from_slice(&0x0403_4b50u32.to_le_bytes()); // signature
        self.buf.extend_from_slice(&20u16.to_le_bytes()); // version needed (2.0)
        self.buf.extend_from_slice(&0x0800u16.to_le_bytes()); // flags: UTF-8 filename
        self.buf.extend_from_slice(&method.to_le_bytes()); // compression method
        self.buf.extend_from_slice(&0u16.to_le_bytes()); // mod time
        self.buf.extend_from_slice(&0u16.to_le_bytes()); // mod date
        self.buf.extend_from_slice(&crc.to_le_bytes());
        self.buf.extend_from_slice(&compressed_size.to_le_bytes());
        self.buf.extend_from_slice(&uncompressed_size.to_le_bytes());
        self.buf
            .extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        self.buf.extend_from_slice(&0u16.to_le_bytes()); // extra len
        self.buf.extend_from_slice(&name_bytes);
        self.buf.extend_from_slice(payload);

        self.entries.push(CentralEntry {
            name: name_bytes,
            crc32: crc,
            compressed_size,
            uncompressed_size,
            local_header_offset,
            method,
        });
    }

    pub fn finish(mut self) -> Vec<u8> {
        let central_start = self.buf.len() as u32;

        for entry in &self.entries {
            // Central directory file header (46 bytes + filename)
            self.buf.extend_from_slice(&0x0201_4b50u32.to_le_bytes()); // signature
            self.buf.extend_from_slice(&20u16.to_le_bytes()); // version made by
            self.buf.extend_from_slice(&20u16.to_le_bytes()); // version needed
            self.buf.extend_from_slice(&0x0800u16.to_le_bytes()); // flags: UTF-8
            self.buf.extend_from_slice(&entry.method.to_le_bytes());
            self.buf.extend_from_slice(&0u16.to_le_bytes()); // mod time
            self.buf.extend_from_slice(&0u16.to_le_bytes()); // mod date
            self.buf.extend_from_slice(&entry.crc32.to_le_bytes());
            self.buf
                .extend_from_slice(&entry.compressed_size.to_le_bytes());
            self.buf
                .extend_from_slice(&entry.uncompressed_size.to_le_bytes());
            self.buf
                .extend_from_slice(&(entry.name.len() as u16).to_le_bytes());
            self.buf.extend_from_slice(&0u16.to_le_bytes()); // extra len
            self.buf.extend_from_slice(&0u16.to_le_bytes()); // comment len
            self.buf.extend_from_slice(&0u16.to_le_bytes()); // disk number
            self.buf.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
            self.buf.extend_from_slice(&0u32.to_le_bytes()); // external attrs
            self.buf
                .extend_from_slice(&entry.local_header_offset.to_le_bytes());
            self.buf.extend_from_slice(&entry.name);
        }

        let central_size = (self.buf.len() as u32) - central_start;
        let count = self.entries.len() as u16;

        // End of central directory record (22 bytes)
        self.buf.extend_from_slice(&0x0605_4b50u32.to_le_bytes()); // signature
        self.buf.extend_from_slice(&0u16.to_le_bytes()); // disk number
        self.buf.extend_from_slice(&0u16.to_le_bytes()); // central dir disk
        self.buf.extend_from_slice(&count.to_le_bytes()); // entries on disk
        self.buf.extend_from_slice(&count.to_le_bytes()); // total entries
        self.buf.extend_from_slice(&central_size.to_le_bytes());
        self.buf.extend_from_slice(&central_start.to_le_bytes());
        self.buf.extend_from_slice(&0u16.to_le_bytes()); // comment len

        self.buf
    }
}

/// Drop a Windows drive prefix (`C:`) from one segment, so a key such as
/// `C:/evil.txt` cannot address a path outside the extraction directory.
fn strip_drive(part: &str) -> &str {
    let bytes = part.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        // Both leading bytes are ASCII, so index 2 is a char boundary.
        &part[2..]
    } else {
        part
    }
}

/// Sanitize and deduplicate a relative path inside the ZIP archive, matching
/// the Node sidecar's naming behavior.
pub fn deduplicate_name(key: &str, prefix: &str, seen: &mut HashSet<String>) -> String {
    let relative = if !prefix.is_empty() {
        key.strip_prefix(prefix).unwrap_or(key)
    } else {
        key
    };
    let source = if relative.is_empty() { key } else { relative };
    // S3 keys are '/'-separated, but a key copied from a Windows path can carry
    // '\' — normalizing first stops `..\..\evil.txt` from surviving as one
    // opaque segment that Windows extractors split back into a traversal.
    let normalized = source.replace('\\', "/");
    let cleaned = normalized
        .split('/')
        .map(strip_drive)
        .filter(|part| !part.is_empty() && *part != "." && *part != "..")
        .collect::<Vec<_>>()
        .join("/");
    let base = if cleaned.is_empty() {
        "file".to_string()
    } else {
        cleaned
    };

    let mut name = base.clone();
    let mut index = 1usize;
    while seen.contains(&name) {
        if let Some(dot) = base.rfind('.').filter(|&pos| pos > 0) {
            name = format!("{} ({}){}", &base[..dot], index, &base[dot..]);
        } else {
            name = format!("{base} ({index})");
        }
        index += 1;
    }
    seen.insert(name.clone());
    name
}

pub fn archive_filename(bucket: &str, prefix: &str) -> String {
    let trimmed = prefix.trim_end_matches('/');
    if trimmed.is_empty() {
        format!("{bucket}.zip")
    } else {
        let leaf = trimmed.rsplit('/').next().unwrap_or(trimmed);
        format!("{bucket}-{leaf}.zip")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::DeflateDecoder;
    use std::io::Read;

    #[test]
    fn builds_valid_zip_with_deflate_and_utf8() {
        let mut zip = ZipBuilder::new();
        let repeated = "hello LinkR2! ".repeat(50);
        zip.add_file("docs/说明.txt", repeated.as_bytes());
        zip.add_file("empty.txt", b"");
        let bytes = zip.finish();

        // Starts with local file header signature
        assert_eq!(&bytes[0..4], b"PK\x03\x04");
        // Ends with EOCD signature (22 bytes from end)
        let eocd = bytes.len() - 22;
        assert_eq!(&bytes[eocd..eocd + 4], b"PK\x05\x06");
        // Entry count == 2
        assert_eq!(u16::from_le_bytes([bytes[eocd + 8], bytes[eocd + 9]]), 2);

        // Verify first entry payload inflates back to original
        let method = u16::from_le_bytes([bytes[8], bytes[9]]);
        let comp_size = u32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]) as usize;
        let name_len = u16::from_le_bytes([bytes[26], bytes[27]]) as usize;
        let data_start = 30 + name_len;
        assert_eq!(method, 8);
        let mut decoder = DeflateDecoder::new(&bytes[data_start..data_start + comp_size]);
        let mut out = String::new();
        decoder.read_to_string(&mut out).unwrap();
        assert_eq!(out, repeated);
    }

    #[test]
    fn deduplicates_and_sanitizes_paths() {
        let mut seen = HashSet::new();
        assert_eq!(deduplicate_name("a/b.txt", "a/", &mut seen), "b.txt");
        assert_eq!(deduplicate_name("a/b.txt", "a/", &mut seen), "b (1).txt");
        assert_eq!(deduplicate_name("../etc/passwd", "", &mut seen), "etc/passwd");
        assert_eq!(archive_filename("media", "2026/photos/"), "media-photos.zip");
        assert_eq!(archive_filename("media", ""), "media.zip");
    }

    #[test]
    fn neutralizes_windows_separators_and_drive_prefixes() {
        let mut seen = HashSet::new();
        // Backslash traversal must not survive as a single opaque segment.
        assert_eq!(deduplicate_name("..\\..\\evil.txt", "", &mut seen), "evil.txt");
        assert_eq!(deduplicate_name("dir\\sub\\file.txt", "", &mut seen), "dir/sub/file.txt");
        // Drive letters and UNC prefixes must not produce an absolute path.
        assert_eq!(deduplicate_name("C:/Windows/evil.dll", "", &mut seen), "Windows/evil.dll");
        assert_eq!(deduplicate_name("\\\\server\\share\\x.txt", "", &mut seen), "server/share/x.txt");
        assert_eq!(deduplicate_name("/etc/passwd", "", &mut seen), "etc/passwd");
        // Nothing usable left: still yields a bounded relative name.
        assert_eq!(deduplicate_name("..\\..", "", &mut seen), "file");
    }
}

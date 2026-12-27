//! Seekable ZIP32 writer. Stream object chunks through Deflate into a private
//! temporary file, then return that file only after writing a valid directory.
//! Keep room for the ZIP64 sentinel and reject wider fields before casting.
use std::collections::HashSet;
use std::io::{self, Seek, SeekFrom, Write};

use flate2::write::DeflateEncoder;
use flate2::Compression;

pub(crate) const ZIP_LIMIT: u64 = u32::MAX as u64 - 1;
pub(crate) const TOO_LARGE: &str = "ZIP 打包总量必须小于 4 GiB，请分批下载。";
const DEFLATE: u16 = 8;
const UTF8: u16 = 0x0800;
const DOS_EPOCH: u16 = 0x21;

fn size_error() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, TOO_LARGE)
}

fn zip_size(value: u64) -> io::Result<u32> {
    if value > ZIP_LIMIT {
        return Err(size_error());
    }
    Ok(value as u32)
}

struct CentralEntry {
    name: String,
    crc32: u32,
    compressed_size: u32,
    uncompressed_size: u32,
    local_header_offset: u32,
}

impl CentralEntry {
    fn header(&self, central: bool) -> io::Result<Vec<u8>> {
        let length = u16::try_from(self.name.len()).map_err(|_| size_error())?;
        let mut buf = Vec::with_capacity(46 + self.name.len());
        if central {
            buf.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
            buf.extend_from_slice(&20u16.to_le_bytes()); // made by
        } else {
            buf.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        }
        for field in [20u16, UTF8, DEFLATE, 0, DOS_EPOCH] {
            buf.extend_from_slice(&field.to_le_bytes());
        }
        for field in [self.crc32, self.compressed_size, self.uncompressed_size] {
            buf.extend_from_slice(&field.to_le_bytes());
        }
        buf.extend_from_slice(&length.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes()); // extra length
        if central {
            buf.extend_from_slice(&[0u8; 10]); // comment, disk, internal + external attributes
            buf.extend_from_slice(&self.local_header_offset.to_le_bytes());
        }
        buf.extend_from_slice(self.name.as_bytes());
        Ok(buf)
    }
}

pub(crate) struct ZipBuilder<W> {
    out: W,
    entries: Vec<CentralEntry>,
    input_bytes: u64,
}

impl<W: Write + Seek> ZipBuilder<W> {
    pub(crate) fn new(out: W) -> Self {
        Self {
            out,
            entries: Vec::new(),
            input_bytes: 0,
        }
    }

    pub(crate) fn remaining(&self) -> u64 {
        ZIP_LIMIT - self.input_bytes
    }

    pub(crate) fn add_file<B: AsRef<[u8]>>(
        &mut self,
        name: String,
        chunks: impl IntoIterator<Item = B>,
    ) -> io::Result<()> {
        let offset = self.out.stream_position()?;
        let mut entry = CentralEntry {
            name,
            crc32: 0,
            compressed_size: 0,
            uncompressed_size: 0,
            local_header_offset: zip_size(offset)?,
        };
        self.out.write_all(&entry.header(false)?)?;
        let payload = self.out.stream_position()?;
        let mut crc = crc32fast::Hasher::new();
        let mut encoder = DeflateEncoder::new(&mut self.out, Compression::fast());
        let mut received = 0u64;
        for chunk in chunks {
            let bytes = chunk.as_ref();
            let count = bytes.len() as u64;
            if count > ZIP_LIMIT - self.input_bytes {
                return Err(size_error());
            }
            received += count;
            self.input_bytes += count;
            crc.update(bytes);
            encoder.write_all(bytes)?;
            zip_size(payload + encoder.total_out())?;
        }
        let end = encoder.finish()?.stream_position()?;
        zip_size(end)?;
        entry.compressed_size = zip_size(end - payload)?;
        entry.uncompressed_size = zip_size(received)?;
        entry.crc32 = crc.finalize();
        self.out.seek(SeekFrom::Start(offset))?;
        self.out.write_all(&entry.header(false)?)?;
        self.out.seek(SeekFrom::Start(end))?;
        self.entries.push(entry);
        Ok(())
    }

    pub(crate) fn finish(mut self) -> io::Result<(W, u64)> {
        let count = u16::try_from(self.entries.len()).map_err(|_| size_error())?;
        if count == u16::MAX {
            return Err(size_error());
        }
        let start = zip_size(self.out.stream_position()?)?;
        for entry in self.entries {
            self.out.write_all(&entry.header(true)?)?;
        }
        let end = self.out.stream_position()?;
        let size = zip_size(end - u64::from(start))?;
        zip_size(end.checked_add(22).ok_or_else(size_error)?)?;
        self.out.write_all(&0x0605_4b50u32.to_le_bytes())?;
        for field in [0, 0, count, count] {
            self.out.write_all(&field.to_le_bytes())?;
        }
        self.out.write_all(&size.to_le_bytes())?;
        self.out.write_all(&start.to_le_bytes())?;
        self.out.write_all(&0u16.to_le_bytes())?;
        self.out.flush()?;
        self.out.rewind()?;
        Ok((self.out, end + 22))
    }
}

pub(crate) fn clean_component(raw: &str) -> Option<String> {
    let mut part = raw;
    while part.len() >= 2 && part.as_bytes()[0].is_ascii_alphabetic() && part.as_bytes()[1] == b':'
    {
        part = &part[2..];
    }
    let cleaned = part.replace(|c: char| c.is_control() || r#":*?"<>|/\"#.contains(c), "_");
    let part = cleaned.trim_end_matches([' ', '.']);
    if part.is_empty() {
        return None;
    }
    let stem = part
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let device = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    Some(if device {
        format!("_{part}")
    } else {
        part.to_owned()
    })
}

fn unique_component(part: &str, dir: &str, file: bool, seen: &mut HashSet<String>) -> String {
    let suffix = if file {
        part.rfind('.').filter(|idx| *idx > 0)
    } else {
        None
    };
    let (stem, ext) = part.split_at(suffix.unwrap_or(part.len()));
    let mut index = 0;
    loop {
        let candidate = if index == 0 {
            format!("{dir}{part}")
        } else {
            format!("{dir}{stem} ({index}){ext}")
        };
        let key = candidate.to_lowercase();
        if !seen.contains(&key) && (!file || !seen.contains(&format!("{key}/"))) {
            // A real file and a directory cannot share a name on extraction.
            if file {
                seen.insert(key);
                return candidate;
            }
            seen.insert(format!("{key}/"));
            return format!("{candidate}/");
        }
        index += 1;
    }
}

pub fn deduplicate_name(key: &str, prefix: &str, seen: &mut HashSet<String>) -> String {
    let relative = key
        .strip_prefix(prefix)
        .filter(|s| !s.is_empty())
        .unwrap_or(key);
    let mut parts: Vec<_> = relative
        .split(['/', '\\'])
        .filter_map(clean_component)
        .collect();
    let leaf = parts.pop().unwrap_or_else(|| "file".to_string());
    let mut dir = String::new();
    for folder in parts {
        dir = unique_component(&folder, &dir, false, seen);
    }
    unique_component(&leaf, &dir, true, seen)
}

pub fn archive_filename(bucket: &str, prefix: &str) -> String {
    let bucket = clean_component(bucket).unwrap_or_else(|| "archive".into());
    match prefix
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .and_then(clean_component)
    {
        Some(leaf) => format!("{bucket}-{leaf}.zip"),
        None => format!("{bucket}.zip"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::DeflateDecoder;
    use std::io::Read;

    #[test]
    fn builds_valid_zip_with_deflate_and_utf8() {
        let mut zip = ZipBuilder::new(std::io::Cursor::new(Vec::new()));
        let repeated = "hello LinkR2! ".repeat(50);
        zip.add_file("docs/说明.txt".into(), repeated.as_bytes().chunks(17))
            .unwrap();
        zip.add_file("empty.txt".into(), [b""]).unwrap();
        let (result, size) = zip.finish().unwrap();
        let bytes = result.into_inner();
        assert_eq!(bytes.len() as u64, size);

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
    fn refuses_narrowing_or_zip64_sentinels() {
        assert_eq!(zip_size(ZIP_LIMIT).unwrap(), u32::MAX - 1);
        assert!(zip_size(u32::MAX as u64).is_err());
        assert!(zip_size(u64::MAX).is_err());
        let mut zip = ZipBuilder::new(std::io::Cursor::new(Vec::new()));
        zip.input_bytes = ZIP_LIMIT - 1;
        assert!(zip.add_file("too-large".into(), [b"a", b"b"]).is_err());
        let mut zip = ZipBuilder::new(std::io::Cursor::new(Vec::new()));
        assert!(zip.add_file("a".repeat(65536), [b""]).is_err());
    }

    #[test]
    fn handles_stream_names_device_files_and_case_collisions() {
        let mut seen = HashSet::new();
        assert_eq!(
            deduplicate_name("C:D:../dir/aux.TXT", "", &mut seen),
            "dir/_aux.TXT"
        );
        assert_eq!(
            deduplicate_name("dir/notes.txt:private", "", &mut seen),
            "dir/notes.txt_private"
        );
        assert_eq!(
            deduplicate_name("dir/NOTES.TXT:private", "", &mut seen),
            "dir/NOTES (1).TXT_private"
        );
        assert_eq!(deduplicate_name("DIR", "", &mut seen), "DIR (1)");
        assert_eq!(
            deduplicate_name("dir/_aux.TXT/child", "", &mut seen),
            "dir/_aux.TXT (1)/child"
        );
        assert_eq!(deduplicate_name("a.b/file", "", &mut seen), "a.b/file");
        assert_eq!(deduplicate_name("a.b/file", "", &mut seen), "a.b/file (1)");
    }

    #[test]
    fn deduplicates_and_sanitizes_paths() {
        let mut seen = HashSet::new();
        assert_eq!(deduplicate_name("a/b.txt", "a/", &mut seen), "b.txt");
        assert_eq!(deduplicate_name("a/b.txt", "a/", &mut seen), "b (1).txt");
        assert_eq!(
            deduplicate_name("../etc/passwd", "", &mut seen),
            "etc/passwd"
        );
        assert_eq!(
            archive_filename("media", "2026/photos/"),
            "media-photos.zip"
        );
        assert_eq!(archive_filename("media", ""), "media.zip");
    }

    #[test]
    fn neutralizes_windows_separators_and_drive_prefixes() {
        let mut seen = HashSet::new();
        // Backslash traversal must not survive as a single opaque segment.
        assert_eq!(
            deduplicate_name("..\\..\\evil.txt", "", &mut seen),
            "evil.txt"
        );
        assert_eq!(
            deduplicate_name("dir\\sub\\file.txt", "", &mut seen),
            "dir/sub/file.txt"
        );
        // Drive letters and UNC prefixes must not produce an absolute path.
        assert_eq!(
            deduplicate_name("C:/Windows/evil.dll", "", &mut seen),
            "Windows/evil.dll"
        );
        assert_eq!(
            deduplicate_name("\\\\server\\share\\x.txt", "", &mut seen),
            "server/share/x.txt"
        );
        assert_eq!(deduplicate_name("/etc/passwd", "", &mut seen), "etc/passwd");
        // Nothing usable left: still yields a bounded relative name.
        assert_eq!(deduplicate_name("..\\..", "", &mut seen), "file");
    }
}

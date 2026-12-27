//! ListMultipartUploads has a two-part cursor. Never expose a partial scan as
//! a complete maintenance list, especially when a user may abort that list.
use super::{send, IncompleteUpload, Target};
use crate::usage;
use quick_xml::{events::Event, Reader};
use std::collections::HashSet;

const INVALID_PAGE: &str = "分片列表不完整，请重新扫描。";
const INVALID_CURSOR: &str = "分片列表分页标记无效，请重新扫描。";

#[derive(Default)]
struct Page {
    uploads: Vec<IncompleteUpload>,
    truncated: String,
    next_key: String,
    next_upload_id: String,
}

impl Page {
    fn cursor(&self) -> Result<Option<(String, String)>, String> {
        match self.truncated.trim() {
            "false" | "0" => Ok(None),
            "true" | "1" if !self.next_key.is_empty() && !self.next_upload_id.is_empty() => {
                Ok(Some((self.next_key.clone(), self.next_upload_id.clone())))
            }
            "true" | "1" => Err(INVALID_CURSOR.into()),
            _ => Err(INVALID_PAGE.into()),
        }
    }
}

fn parse_page(xml: &str) -> Result<Page, String> {
    let mut reader = Reader::from_str(xml);
    // Keys and pagination markers are opaque and may contain leading spaces.
    reader.config_mut().trim_text(false);
    let mut result = Page::default();
    let mut path = Vec::new();
    let mut entry = None;
    let mut closed = false;
    loop {
        let event = reader.read_event().map_err(|_| INVALID_PAGE)?;
        match event {
            Event::Start(tag) => {
                let name = tag.local_name().as_ref().to_vec();
                if closed || (path.is_empty() && name != b"ListMultipartUploadsResult") {
                    return Err(INVALID_PAGE.into());
                }
                if path.len() == 1 && name == b"Upload" {
                    entry = Some(IncompleteUpload {
                        key: String::new(),
                        upload_id: String::new(),
                        initiated: String::new(),
                    });
                }
                path.push(name);
            }
            Event::End(_) => {
                if path.len() == 2 {
                    if let Some(item) = entry.take() {
                        if item.key.is_empty() || item.upload_id.is_empty() {
                            return Err(INVALID_PAGE.into());
                        }
                        result.uploads.push(item);
                    }
                }
                path.pop().ok_or(INVALID_PAGE)?;
                if path.is_empty() {
                    closed = true;
                }
            }
            Event::Text(_) | Event::CData(_) => {
                let text = match event {
                    Event::Text(value) => value.unescape().map_err(|_| INVALID_PAGE)?,
                    Event::CData(value) => value.decode().map_err(|_| INVALID_PAGE)?,
                    _ => unreachable!(),
                };
                let tag = path.last().map(Vec::as_slice).unwrap_or_default();
                if let Some(item) = entry.as_mut().filter(|_| path.len() == 3) {
                    match tag {
                        b"Key" => item.key.push_str(&text),
                        b"UploadId" => item.upload_id.push_str(&text),
                        b"Initiated" => item.initiated.push_str(&text),
                        _ => {}
                    }
                } else if path.len() == 2 {
                    match tag {
                        b"IsTruncated" => result.truncated.push_str(&text),
                        b"NextKeyMarker" => result.next_key.push_str(&text),
                        b"NextUploadIdMarker" => result.next_upload_id.push_str(&text),
                        _ => {}
                    }
                }
            }
            Event::Empty(tag) if tag.local_name().as_ref() == b"Upload" => {
                return Err(INVALID_PAGE.into())
            }
            Event::Eof if closed && path.is_empty() => return Ok(result),
            Event::Eof => return Err(INVALID_PAGE.into()),
            _ => {}
        }
    }
}

pub async fn list_multipart_uploads(
    target: &Target,
    bucket: &str,
) -> Result<Vec<IncompleteUpload>, String> {
    let mut params = vec![("uploads".to_owned(), String::new())];
    let mut cursors = HashSet::new();
    let mut seen = HashSet::new();
    let mut uploads = Vec::new();
    loop {
        let id = Some(target.connection_id.as_str());
        usage::assert_quota(id, bucket, usage::QuotaAction::List, 0).await?;
        usage::record_operation(id, 'A', 1);
        let xml = send(target, "GET", &format!("/{bucket}"), &params, None, &[]).await?;
        let page = parse_page(&xml)?;
        let next = page.cursor()?;
        let previous = uploads.len();
        uploads.extend(
            page.uploads
                .into_iter()
                .filter(|item| seen.insert((item.key.clone(), item.upload_id.clone()))),
        );
        let Some((key, upload)) = next else {
            return Ok(uploads);
        };
        if previous == uploads.len() || !cursors.insert((key.clone(), upload.clone())) {
            return Err(INVALID_CURSOR.into());
        }
        params.truncate(1);
        params.push(("key-marker".into(), key));
        params.push(("upload-id-marker".into(), upload));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_xml_entities_spaces_and_both_markers() {
        let page = parse_page(r#"<ListMultipartUploadsResult xmlns="urn:aws">
          <Upload><Key> &amp; a/ </Key><UploadId><![CDATA[ID+/=]]></UploadId><Initiated>2026</Initiated></Upload>
          <IsTruncated>true</IsTruncated><NextKeyMarker> &amp; a/ </NextKeyMarker>
          <NextUploadIdMarker>ID+/=</NextUploadIdMarker>
        </ListMultipartUploadsResult>"#).unwrap();
        assert_eq!(page.uploads[0].key, " & a/ ");
        assert_eq!(page.uploads[0].upload_id, "ID+/=");
        assert_eq!(
            page.cursor().unwrap(),
            Some((" & a/ ".into(), "ID+/=".into()))
        );
    }

    #[test]
    fn rejects_partial_xml_or_truncated_page_without_cursor() {
        for xml in [
            "<Error><Message>Denied</Message></Error>",
            "<ListMultipartUploadsResult><IsTruncated>false</IsTruncated>",
            "<ListMultipartUploadsResult><Upload/></ListMultipartUploadsResult>",
            "<ListMultipartUploadsResult><IsTruncated>true</IsTruncated><NextKeyMarker>a</NextKeyMarker></ListMultipartUploadsResult>",
        ] {
            assert!(parse_page(xml).and_then(|page| page.cursor()).is_err());
        }
        assert!(parse_page("<ListMultipartUploadsResult><IsTruncated>false</IsTruncated></ListMultipartUploadsResult>")
            .unwrap().cursor().unwrap().is_none());
    }
}

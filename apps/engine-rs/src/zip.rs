//! A stored (uncompressed) ZIP writer for handing a workspace over.
//!
//! The engine serves single files; a survey is a folder — rasters, sidecars,
//! scripts, outputs — and the way to take it away is one archive that keeps the
//! tree. Compression would be a dependency for a job the disk already does, so
//! the entries are stored: every byte arrives as it sat on disk, and any
//! unzipper reads it.
//!
//! The format is written out by hand rather than pulled in, which keeps the
//! engine a single binary with no C bindings: local file header, the bytes, a
//! central directory and an end record.
//!
//! Three decisions shape the bytes. Every timestamp is the same fixed DOS stamp
//! (1980-01-01 00:00), because the filesystem mtime is not part of what a
//! handover promises, and a fixed stamp makes two runs over unchanged files
//! produce the same archive — which is what lets a caller compare archives, or
//! cache one, without unpacking it. Names carry the UTF-8 flag (0x0800) so a
//! site name with an accent survives the trip. Every field is 32 bits: no
//! ZIP64, so an entry that would push the archive past `u32::MAX` bytes is left
//! out rather than written with a length that wraps.
//!
//! Paths are checked before they are written. A name that is empty once its
//! leading separators are gone, or that has a `..` segment, is dropped: the
//! archive is built from a workspace but extracted somewhere else, and a name
//! that climbs out of the extraction folder is not a file anyone meant to hand
//! over. Both `/` and `\` count as separators in that check, because a Windows
//! extractor reads a backslash as one.

/// The CRC-32 every ZIP entry must carry, in the polynomial ZIP uses.
///
/// Reflected 0xEDB88320, initial value 0xFFFFFFFF, final xor 0xFFFFFFFF. The
/// table is built at compile time: a workspace can be a few hundred megabytes,
/// and eight shifts per byte is a visible cost on a download that also has to
/// reach the network.
pub fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &byte in bytes {
        crc = (crc >> 8) ^ CRC_TABLE[((crc ^ byte as u32) & 0xFF) as usize];
    }
    !crc
}

/// One entry the archive will hold: a path inside the ZIP (`data/raw/dem/dem.tif`)
/// and the bytes to store under it.
#[derive(Debug, Clone)]
pub struct Entry {
    pub path: String,
    pub bytes: Vec<u8>,
}

/// Build a ZIP archive from the entries, in the order given.
///
/// Paths are used as given, with `/` separators and no leading slash: a ZIP is
/// a flat list of names, and the tree is whatever the names spell. An empty
/// entry list is a valid, empty archive.
///
/// Entries that cannot be written are skipped rather than reported: a path that
/// is empty, only separators, or carries a `..` segment; a name longer than the
/// 16-bit name field; an entry that would take the archive past `u32::MAX`
/// bytes, which is the ceiling without ZIP64. Skipping is the contract because
/// the caller is a download handler: the right answer to one file it cannot
/// archive is an archive of the rest, not a failed handover.
pub fn write_zip(entries: &[Entry]) -> Vec<u8> {
    let estimate = entries.iter().fold(END_RECORD_LEN, |total, entry| {
        total.saturating_add(
            LOCAL_HEADER_LEN + CENTRAL_HEADER_LEN + 2 * entry.path.len() + entry.bytes.len(),
        )
    });
    let mut out: Vec<u8> = Vec::with_capacity(estimate);
    let mut written: Vec<Written> = Vec::new();
    // Central directory bytes promised so far. Kept alongside the buffer so an
    // entry can be measured against the room left in the whole file before any
    // of it is written.
    let mut central_len = 0usize;

    for entry in entries {
        // The end record counts entries in 16 bits; past that nothing else can
        // be added either, so stop rather than write a count that is a lie.
        if written.len() >= u16::MAX as usize {
            break;
        }
        let Some(name) = archive_name(&entry.path) else {
            continue;
        };
        if name.len() > u16::MAX as usize
            || !entry_fits(out.len(), central_len, name.len(), entry.bytes.len())
        {
            continue;
        }

        let crc = crc32(&entry.bytes);
        let size = entry.bytes.len() as u32;
        let offset = out.len() as u32;
        let name_len = name.len() as u16;

        // Local file header (0x04034b50), then the name, then the bytes.
        push_u32(&mut out, LOCAL_HEADER_SIGNATURE);
        push_u16(&mut out, VERSION);
        push_u16(&mut out, NAMES_ARE_UTF8);
        push_u16(&mut out, STORED);
        push_u16(&mut out, DOS_TIME);
        push_u16(&mut out, DOS_DATE);
        push_u32(&mut out, crc);
        push_u32(&mut out, size);
        push_u32(&mut out, size);
        push_u16(&mut out, name_len);
        push_u16(&mut out, 0); // no extra field
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&entry.bytes);

        central_len += CENTRAL_HEADER_LEN + name.len();
        written.push(Written {
            name: name.into_bytes(),
            crc,
            size,
            offset,
        });
    }

    let central_offset = out.len() as u32;
    for entry in &written {
        let name_len = entry.name.len() as u16;
        // Central directory header (0x02014b50): the same facts as the local
        // header, plus where the local header is and how the entry may be
        // treated. External attributes 0: these are files, not modes.
        push_u32(&mut out, CENTRAL_HEADER_SIGNATURE);
        push_u16(&mut out, VERSION); // version made by
        push_u16(&mut out, VERSION); // version needed to extract
        push_u16(&mut out, NAMES_ARE_UTF8);
        push_u16(&mut out, STORED);
        push_u16(&mut out, DOS_TIME);
        push_u16(&mut out, DOS_DATE);
        push_u32(&mut out, entry.crc);
        push_u32(&mut out, entry.size);
        push_u32(&mut out, entry.size);
        push_u16(&mut out, name_len);
        push_u16(&mut out, 0); // no extra field
        push_u16(&mut out, 0); // no comment
        push_u16(&mut out, 0); // first disk
        push_u16(&mut out, 0); // internal attributes
        push_u32(&mut out, 0); // external attributes
        push_u32(&mut out, entry.offset);
        out.extend_from_slice(&entry.name);
    }
    let central_size = out.len() as u32 - central_offset;

    // End of central directory (0x06054b50), 22 bytes, no comment.
    let count = written.len() as u16;
    push_u32(&mut out, END_RECORD_SIGNATURE);
    push_u16(&mut out, 0); // this disk
    push_u16(&mut out, 0); // disk holding the central directory
    push_u16(&mut out, count); // entries on this disk
    push_u16(&mut out, count); // entries in total
    push_u32(&mut out, central_size);
    push_u32(&mut out, central_offset);
    push_u16(&mut out, 0); // comment length
    out
}

const LOCAL_HEADER_SIGNATURE: u32 = 0x0403_4b50;
const CENTRAL_HEADER_SIGNATURE: u32 = 0x0201_4b50;
const END_RECORD_SIGNATURE: u32 = 0x0605_4b50;

/// ZIP 2.0, which is what a stored entry and the UTF-8 flag require.
const VERSION: u16 = 20;

/// General purpose bit 11: the file name is UTF-8. Everything else — no
/// encryption, no data descriptor — is zero.
const NAMES_ARE_UTF8: u16 = 0x0800;

/// Method 0: the bytes are the file.
const STORED: u16 = 0;

/// 1980-01-01 00:00, the earliest instant the DOS fields can hold. Fixed
/// rather than taken from the files: the archive is a function of its entries.
const DOS_DATE: u16 = 0x0021;
const DOS_TIME: u16 = 0;

const LOCAL_HEADER_LEN: usize = 30;
const CENTRAL_HEADER_LEN: usize = 46;
const END_RECORD_LEN: usize = 22;

/// What the central directory has to repeat about an entry already in the file.
struct Written {
    name: Vec<u8>,
    crc: u32,
    size: u32,
    /// Where the entry's local header starts.
    offset: u32,
}

/// The name to write for a path, or `None` when the path cannot be one.
///
/// Leading separators go first: an absolute path names a place outside the
/// archive, and the archive only holds names. The remaining segments are
/// checked for `..`, on `/` and on `\` alike. The name is otherwise returned as
/// given — no separator is rewritten, so what a caller passes is what the
/// archive contains.
fn archive_name(path: &str) -> Option<String> {
    let trimmed = path.trim_start_matches(['/', '\\']);
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.split(['/', '\\']).any(|segment| segment == "..") {
        return None;
    }
    Some(trimmed.to_string())
}

/// Whether an entry of this name and payload still leaves every 32-bit field
/// in range once the archive is finished.
///
/// `written` is the local-header region so far, `central_len` what the central
/// directory will take for the entries already accepted; the end record is
/// counted too. The finished file has to stay within `u32::MAX` bytes, because
/// the size of the central directory, its offset and every local header offset
/// are written in 32 bits and a reader would otherwise be handed a truncated
/// number.
fn entry_fits(written: usize, central_len: usize, name_len: usize, data_len: usize) -> bool {
    written
        .checked_add(LOCAL_HEADER_LEN + name_len + data_len)
        .and_then(|total| total.checked_add(central_len + CENTRAL_HEADER_LEN + name_len))
        .and_then(|total| total.checked_add(END_RECORD_LEN))
        .is_some_and(|total| total <= u32::MAX as usize)
}

fn push_u16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn push_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

/// The CRC-32 table for the reflected polynomial 0xEDB88320, built by the
/// compiler so `crc32` is one lookup per byte at run time.
const CRC_TABLE: [u32; 256] = crc_table();

const fn crc_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut index = 0;
    while index < 256 {
        let mut crc = index as u32;
        let mut bit = 0;
        while bit < 8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
            bit += 1;
        }
        table[index] = crc;
        index += 1;
    }
    table
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, bytes: &[u8]) -> Entry {
        Entry {
            path: path.to_string(),
            bytes: bytes.to_vec(),
        }
    }

    fn u16_at(bytes: &[u8], at: usize) -> u16 {
        u16::from_le_bytes([bytes[at], bytes[at + 1]])
    }

    fn u32_at(bytes: &[u8], at: usize) -> u32 {
        u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
    }

    /// One entry as a reader sees it: what the central directory says, what the
    /// local header says, and the bytes between the local header and its
    /// neighbour.
    #[derive(Debug)]
    struct Parsed {
        name: String,
        crc: u32,
        size: u32,
        bytes: Vec<u8>,
        flags: u16,
        method: u16,
        time: u16,
        date: u16,
        version_made_by: u16,
        version_needed: u16,
        external_attributes: u32,
        local_name: String,
        local_flags: u16,
        local_method: u16,
        local_time: u16,
        local_date: u16,
    }

    /// A reader small enough to trust, and independent of the writer: it finds
    /// the end record by its signature the way an unzipper does, walks the
    /// central directory, then follows each entry's offset back to its local
    /// header to collect the stored bytes.
    ///
    /// The writer emits no archive comment, so the record it finds must be the
    /// last 22 bytes — a check of its own.
    fn parse(zip: &[u8]) -> Vec<Parsed> {
        assert!(zip.len() >= 22, "an archive is at least its end record");
        let end = (0..=zip.len() - 22)
            .rev()
            .find(|&at| {
                u32_at(zip, at) == END_RECORD_SIGNATURE
                    && at + 22 + u16_at(zip, at + 20) as usize == zip.len()
            })
            .expect("an end record");
        assert_eq!(u16_at(zip, end + 4), 0, "the archive is one disk");
        assert_eq!(u16_at(zip, end + 6), 0, "the directory is on this disk");
        let count = u16_at(zip, end + 10);
        assert_eq!(u16_at(zip, end + 8), count, "every entry is on this disk");
        let size = u32_at(zip, end + 12) as usize;
        let offset = u32_at(zip, end + 16) as usize;
        assert_eq!(
            offset + size,
            end,
            "the directory ends where the end record starts"
        );

        let mut entries = Vec::new();
        let mut at = offset;
        for _ in 0..count {
            assert_eq!(
                u32_at(zip, at),
                CENTRAL_HEADER_SIGNATURE,
                "central header signature"
            );
            let name_len = u16_at(zip, at + 28) as usize;
            let extra_len = u16_at(zip, at + 30) as usize;
            let comment_len = u16_at(zip, at + 32) as usize;
            assert_eq!(u16_at(zip, at + 34), 0, "the entry starts on this disk");
            let name =
                String::from_utf8(zip[at + 46..at + 46 + name_len].to_vec()).expect("a UTF-8 name");
            let local = u32_at(zip, at + 42) as usize;
            assert_eq!(
                u32_at(zip, local),
                LOCAL_HEADER_SIGNATURE,
                "local header signature"
            );
            let local_name_len = u16_at(zip, local + 26) as usize;
            let local_extra_len = u16_at(zip, local + 28) as usize;
            let local_name =
                String::from_utf8(zip[local + 30..local + 30 + local_name_len].to_vec())
                    .expect("a UTF-8 local name");
            let size = u32_at(zip, at + 24);
            let start = local + 30 + local_name_len + local_extra_len;
            entries.push(Parsed {
                name,
                crc: u32_at(zip, at + 16),
                size,
                bytes: zip[start..start + size as usize].to_vec(),
                flags: u16_at(zip, at + 8),
                method: u16_at(zip, at + 10),
                time: u16_at(zip, at + 12),
                date: u16_at(zip, at + 14),
                version_made_by: u16_at(zip, at + 4),
                version_needed: u16_at(zip, at + 6),
                external_attributes: u32_at(zip, at + 38),
                local_name,
                local_flags: u16_at(zip, local + 6),
                local_method: u16_at(zip, local + 8),
                local_time: u16_at(zip, local + 10),
                local_date: u16_at(zip, local + 12),
            });
            at += 46 + name_len + extra_len + comment_len;
        }
        assert_eq!(at, offset + size, "the directory holds exactly its entries");
        entries
    }

    #[test]
    fn crc32_matches_the_standard_check_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b""), 0);
        // Two more values from an independent implementation (zlib), so the
        // table is not merely self-consistent.
        assert_eq!(crc32(b"left"), 0x7A67_E768);
        assert_eq!(crc32(&[0x00, 0x01, 0x02, 0xFF]), 0x3FB2_3824);
    }

    #[test]
    fn a_two_entry_archive_reads_back_through_its_central_directory() {
        let dem: &[u8] = b"II*\x00 not really a tiff";
        let mask: &[u8] = &[0x00, 0x01, 0x02, 0xFF];
        let zip = write_zip(&[
            entry("data/raw/dem/dem.tif", dem),
            entry("outputs/mask.bin", mask),
        ]);

        assert_eq!(
            u32_at(&zip, 0),
            LOCAL_HEADER_SIGNATURE,
            "the file starts with an entry"
        );

        let entries = parse(&zip);
        assert_eq!(entries.len(), 2);
        let expected = [
            ("data/raw/dem/dem.tif", dem, 0x962D_5F5C),
            ("outputs/mask.bin", mask, 0x3FB2_3824),
        ];
        for (parsed, (path, bytes, crc)) in entries.iter().zip(expected) {
            assert_eq!(parsed.name, path);
            assert_eq!(parsed.local_name, path);
            assert_eq!(parsed.bytes, bytes);
            assert_eq!(parsed.size as usize, bytes.len());
            // The CRC comes from zlib, not from this module's own function.
            assert_eq!(parsed.crc, crc);
            assert_eq!(parsed.crc, crc32(bytes));
            assert_eq!(parsed.flags, 0x0800, "names are UTF-8");
            assert_eq!(parsed.local_flags, 0x0800);
            assert_eq!(parsed.method, 0, "stored");
            assert_eq!(parsed.local_method, 0);
            assert_eq!(parsed.version_needed, 20);
            assert_eq!(parsed.version_made_by, 20);
            assert_eq!(parsed.external_attributes, 0);
        }
    }

    #[test]
    fn an_empty_entry_list_is_the_twenty_two_byte_end_record() {
        let zip = write_zip(&[]);
        assert_eq!(zip.len(), 22);
        assert_eq!(u32_at(&zip, 0), END_RECORD_SIGNATURE);
        assert_eq!(u16_at(&zip, 4), 0, "this disk");
        assert_eq!(u16_at(&zip, 6), 0, "the directory's disk");
        assert_eq!(u16_at(&zip, 8), 0, "entries on this disk");
        assert_eq!(u16_at(&zip, 10), 0, "entries in total");
        assert_eq!(u32_at(&zip, 12), 0, "directory size");
        assert_eq!(u32_at(&zip, 16), 0, "directory offset");
        assert_eq!(u16_at(&zip, 20), 0, "comment length");
        assert!(parse(&zip).is_empty());
    }

    #[test]
    fn a_path_with_a_parent_segment_is_skipped() {
        // The kept entry comes last, so the test also proves a skipped entry
        // leaves no gap in the offsets the central directory records.
        let zip = write_zip(&[
            entry("data/../../etc/passwd", b"nope"),
            entry("..", b"nope"),
            entry("data/../notes.txt", b"nope"),
            entry("data/notes.txt", b"kept"),
        ]);
        let entries = parse(&zip);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "data/notes.txt");
        assert_eq!(entries[0].bytes, b"kept");
        assert_eq!(entries[0].crc, 0xFB28_6A06);
    }

    #[test]
    fn a_backslash_hidden_parent_segment_is_skipped() {
        // A Windows extractor reads `\` as a separator, so `..` behind a
        // backslash climbs out of the extraction folder just as `/..` does.
        // A harmless backslash name is stored exactly as given.
        let zip = write_zip(&[
            entry("data\\..\\..\\etc\\passwd", b"nope"),
            entry("data\\raw\\dem.tif", b"kept as given"),
        ]);
        let entries = parse(&zip);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "data\\raw\\dem.tif");
    }

    #[test]
    fn a_leading_slash_is_stripped_from_the_written_name() {
        let zip = write_zip(&[
            entry("/data/raw/dem.tif", b"left"),
            entry("//outputs/report.pdf", b"right"),
            entry("/", b"nothing to name"),
        ]);
        let entries = parse(&zip);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].name, "data/raw/dem.tif");
        assert_eq!(entries[0].crc, 0x7A67_E768);
        assert_eq!(entries[1].name, "outputs/report.pdf");
        assert_eq!(entries[1].crc, 0xB4CA_7514);
        assert!(entries.iter().all(|entry| !entry.name.starts_with('/')));
    }

    #[test]
    fn nested_paths_keep_the_folders_their_names_spell() {
        let zip = write_zip(&[
            entry("site/raw/sentinel-2/2023-06-05/B04.tif", b"4"),
            entry("site/outputs/survey.pdf", b"%PDF-1.4"),
        ]);
        let entries = parse(&zip);
        let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "site/raw/sentinel-2/2023-06-05/B04.tif",
                "site/outputs/survey.pdf",
            ],
            "the order given is the order stored, and the folders are the names"
        );
        assert_eq!(entries[0].bytes, b"4");
        assert_eq!(entries[1].bytes, b"%PDF-1.4");
    }

    #[test]
    fn every_entry_carries_the_same_fixed_dos_stamp() {
        let entries = parse(&write_zip(&[entry("a.txt", b"a"), entry("b/c.txt", b"c")]));
        for entry in &entries {
            // 1980-01-01 00:00: the earliest DOS date, held fixed so two runs
            // over the same files produce the same bytes.
            assert_eq!(entry.time, 0);
            assert_eq!(entry.date, 0x0021);
            assert_eq!(entry.local_time, 0);
            assert_eq!(entry.local_date, 0x0021);
        }
        assert_eq!(
            write_zip(&[entry("a.txt", b"a")]),
            write_zip(&[entry("a.txt", b"a")]),
            "the archive depends on its entries and nothing else"
        );
    }

    #[test]
    fn a_name_too_long_for_the_name_field_is_skipped() {
        let long = format!("d/{}", "x".repeat(u16::MAX as usize));
        assert!(long.len() > u16::MAX as usize);
        let zip = write_zip(&[entry(&long, b"nope"), entry("short.txt", b"kept")]);
        let entries = parse(&zip);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "short.txt");
    }

    #[test]
    fn an_entry_that_would_overrun_the_32_bit_fields_is_skipped() {
        // Four gigabytes of bytes cannot be allocated in a test, so the guard
        // is checked where it lives: the arithmetic the writer consults.
        assert!(entry_fits(0, 0, 10, 10));
        // The end record and the central header of the entry itself still have
        // to fit after the bytes: 98 bytes before anything else.
        assert!(entry_fits(0, 0, 0, u32::MAX as usize - 98));
        assert!(!entry_fits(0, 0, 0, u32::MAX as usize - 97));
        // An offset that is already at the ceiling has no room for a header.
        assert!(!entry_fits(u32::MAX as usize, 0, 0, 30));
        // Arithmetic that would wrap is refused, not wrapped.
        assert!(!entry_fits(usize::MAX, 0, 0, 1));
    }
}

//! The one TIFF dialect the `tiff` crate refuses: 32-bit float samples with
//! Predictor 2.
//!
//! Horizontal differencing (`Predictor: 2`) stores each sample as the
//! difference from the one before it in the row, which for float data is
//! applied to the *bit patterns*, not to the numbers — so a decoder must add
//! them back as unsigned integers of the sample width and only then reinterpret
//! them as `f32`. `tiff` 0.9 does that for 8/16/32/64-bit integers and returns
//! `UnsupportedError::HorizontalPredictor` for `F32`/`F64`, which is a decoding
//! detail rather than a property of the file: the arithmetic is the same.
//!
//! That matters here because the providers hand us exactly that: DE Africa's
//! WCS answers with LZW + Predictor 2 float GeoTIFFs, so a fetched DEM or a
//! CHIRPS rainfall month landed in the workspace unreadable, and every method
//! that needed it failed with "the Decoder does not support the image format".
//!
//! This module reads that narrow shape and nothing else. Anything it does not
//! recognise returns `None`, so the caller keeps the `tiff` crate's own message
//! rather than one invented here.
//!
//! Supported: single-band 32-bit IEEE float, Predictor 2, PlanarConfiguration
//! chunky, compression none or LZW, striped or tiled. That is what the failing
//! files were; a wider reader belongs in a decoder crate, not here.

use std::io::{BufReader, Read, Seek};
use std::path::Path;

use tiff::decoder::{ChunkType, Decoder};
use tiff::tags::Tag;
use tiff::ColorType;

/// Read a file this module recognises, or `None` when it is not that shape.
pub fn decode_float_horizontal(path: &Path) -> Result<Option<(u32, u32, Vec<f64>)>, String> {
    let label = path.display().to_string();
    let file = std::fs::File::open(path).map_err(|e| format!("cannot open {label}: {e}"))?;
    let mut decoder =
        Decoder::new(BufReader::new(file)).map_err(|e| format!("{label} is not a TIFF: {e}"))?;

    let color = decoder
        .colortype()
        .map_err(|e| format!("{label} has no readable colour type: {e}"))?;
    let (width, height) = decoder
        .dimensions()
        .map_err(|e| format!("{label} has no raster dimensions: {e}"))?;
    let bits = first_short(&mut decoder, Tag::BitsPerSample).unwrap_or(0);
    let sample_format = first_short(&mut decoder, Tag::SampleFormat).unwrap_or(1); // 1 = uint
    let predictor = first_short(&mut decoder, Tag::Predictor).unwrap_or(1);
    let compression = first_short(&mut decoder, Tag::Compression).unwrap_or(1);
    let samples_per_pixel = first_short(&mut decoder, Tag::SamplesPerPixel).unwrap_or(1);
    // The narrow shape: one 32-bit float band, horizontally predicted.
    //
    // PlanarConfiguration is deliberately not checked. DE Africa writes `2`
    // (planar) even on single-band data, where the two configurations describe
    // the same bytes — requiring `1` rejected every file the providers send.
    if !matches!(color, ColorType::Gray(32))
        || bits != 32
        || sample_format != 3 // 3 = IEEE floating point
        || predictor != 2
        || samples_per_pixel != 1
    {
        return Ok(None);
    }

    let chunks = decoder.get_chunk_type();
    // The sample bytes carry the file's own byte order, and the decoder does
    // not expose it: two bytes of header say it, which is all this needs.
    let little = header_is_little_endian(path)?;
    let offsets = match chunks {
        ChunkType::Tile => unsigned_vec(&mut decoder, Tag::TileOffsets),
        ChunkType::Strip => unsigned_vec(&mut decoder, Tag::StripOffsets),
    };
    let counts = match chunks {
        ChunkType::Tile => unsigned_vec(&mut decoder, Tag::TileByteCounts),
        ChunkType::Strip => unsigned_vec(&mut decoder, Tag::StripByteCounts),
    };
    let (Some(offsets), Some(counts)) = (offsets, counts) else {
        return Ok(None);
    };
    if offsets.is_empty() || offsets.len() != counts.len() {
        return Ok(None);
    }
    // Tile width/height, or the strip's full width and its rows.
    let (chunk_w, chunk_h, across, down) = match chunks {
        ChunkType::Tile => {
            let tile_w = first_long(&mut decoder, Tag::TileWidth).unwrap_or(0);
            let tile_h = first_long(&mut decoder, Tag::TileLength).unwrap_or(0);
            if tile_w == 0 || tile_h == 0 {
                return Ok(None);
            }
            let across = width.div_ceil(tile_w);
            let down = height.div_ceil(tile_h);
            (tile_w, tile_h, across, down)
        }
        ChunkType::Strip => {
            let rows = first_long(&mut decoder, Tag::RowsPerStrip).unwrap_or(height);
            let rows = rows.min(height).max(1);
            (width, rows, 1, height.div_ceil(rows))
        }
    };

    let mut file = std::fs::File::open(path).map_err(|e| format!("cannot open {label}: {e}"))?;
    let mut band = vec![f64::NAN; width as usize * height as usize];
    let row_bytes = chunk_w as usize * 4;

    for (index, (offset, count)) in offsets.iter().zip(&counts).enumerate() {
        let (cx, cy) = match chunks {
            ChunkType::Tile => {
                let tx = index as u32 % across;
                let ty = index as u32 / across;
                (tx * chunk_w, ty * chunk_h)
            }
            ChunkType::Strip => (0, index as u32 * chunk_h),
        };
        if cy >= height {
            continue;
        }
        file.seek(std::io::SeekFrom::Start(*offset))
            .map_err(|e| format!("{label}: cannot seek to chunk {index}: {e}"))?;
        let mut raw = vec![0u8; *count as usize];
        file.read_exact(&mut raw)
            .map_err(|e| format!("{label}: cannot read chunk {index}: {e}"))?;
        let raw = match compression {
            1 => raw, // none
            5 => lzw(&raw).map_err(|e| format!("{label}: chunk {index}: {e}"))?,
            other => {
                return Err(format!(
                    "{label}: {width}×{height} float with horizontal prediction is stored with \
                     compression {other}, which this build cannot read (LZW and uncompressed are)."
                ))
            }
        };
        // A short final strip is legal; a short tile is not.
        let rows = match chunks {
            ChunkType::Strip => (height - cy).min(chunk_h),
            ChunkType::Tile => chunk_h,
        };
        let need = row_bytes * rows as usize;
        if raw.len() < need {
            return Err(format!(
                "{label}: chunk {index} decodes to {} bytes, expected {need}",
                raw.len()
            ));
        }
        for row in 0..rows {
            let start = row as usize * row_bytes;
            let mut previous: u32 = 0;
            for sample in 0..chunk_w as usize {
                let at = start + sample * 4;
                let stored = if little {
                    u32::from_le_bytes([raw[at], raw[at + 1], raw[at + 2], raw[at + 3]])
                } else {
                    u32::from_be_bytes([raw[at], raw[at + 1], raw[at + 2], raw[at + 3]])
                };
                // The prediction is subtraction on the sample's bit pattern, so
                // it is undone by wrapping addition on the same width.
                let value = if sample == 0 {
                    stored
                } else {
                    stored.wrapping_add(previous)
                };
                previous = value;
                let x = cx as usize + sample;
                let y = cy as usize + row as usize;
                if x < width as usize && y < height as usize {
                    band[y * width as usize + x] = f64::from(f32::from_bits(value));
                }
            }
        }
        let _ = (down, chunk_h);
    }

    Ok(Some((width, height, band)))
}

/// A tag that may be absent: absent is a default, not a failure.
fn first_short<R: Read + Seek>(decoder: &mut Decoder<R>, tag: Tag) -> Option<u16> {
    decoder.get_tag_unsigned::<u16>(tag).ok()
}

fn first_long<R: Read + Seek>(decoder: &mut Decoder<R>, tag: Tag) -> Option<u32> {
    decoder.get_tag_unsigned::<u32>(tag).ok()
}

fn unsigned_vec<R: Read + Seek>(decoder: &mut Decoder<R>, tag: Tag) -> Option<Vec<u64>> {
    decoder.find_tag_unsigned_vec::<u64>(tag).ok().flatten()
}

/// `II` is little-endian, `MM` big; anything else is not a TIFF.
fn header_is_little_endian(path: &Path) -> Result<bool, String> {
    let mut head = [0u8; 2];
    std::fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut head))
        .map_err(|e| format!("{}: cannot read its header: {e}", path.display()))?;
    match &head {
        b"II" => Ok(true),
        b"MM" => Ok(false),
        _ => Err(format!(
            "{} is not a TIFF (no II/MM signature)",
            path.display()
        )),
    }
}

/// TIFF's LZW: MSB-first codes with the early size change libtiff writes.
fn lzw(raw: &[u8]) -> Result<Vec<u8>, String> {
    let mut decoder = weezl::decode::Decoder::with_tiff_size_switch(weezl::BitOrder::Msb, 8);
    decoder
        .decode(raw)
        .map_err(|error| format!("LZW data is corrupt: {error}"))
}

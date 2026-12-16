//! Raster reading and writing: the decoded grid, its georeferencing, and the
//! small GeoTIFF writer the engine's own outputs are produced with.
//!
//! Reading is the pure-Rust `tiff` decoder the layer index already used; this
//! module adds what it lacked — the GeoTIFF tags (pixel scale, tiepoint,
//! CRS key, NoData) — so a layer's extent is read from the file instead of
//! assuming the AOI. Writing exists because the `tiff` encoder cannot emit
//! georeferencing tags, and an un-georeferenced output is a map that cannot
//! be drawn where it belongs.

use std::io::BufReader;
use std::path::Path;

use tiff::decoder::{Decoder, DecodingResult};
use tiff::tags::Tag;
use tiff::ColorType;

/// Pixels above this are refused: a decoded f64 grid of that size is already
/// hundreds of megabytes inside a 1 g container.
pub const MAX_PIXELS: usize = 32_000_000;

/// A north-up affine georeferencing: model coordinate of the top-left corner
/// of pixel (0, 0), pixel size, CRS and NoData value when the file has them.
#[derive(Debug, Clone, PartialEq)]
pub struct GeoRef {
    pub epsg: u32,
    pub origin_x: f64,
    pub origin_y: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    pub nodata: Option<f64>,
}

impl GeoRef {
    /// Model coordinate (x, y) of fractional pixel (col, row), where integer
    /// coordinates are pixel *centres* — the form sampling code wants.
    pub fn pixel_center(&self, col: f64, row: f64) -> (f64, f64) {
        (
            self.origin_x + (col + 0.5) * self.scale_x,
            self.origin_y - (row + 0.5) * self.scale_y,
        )
    }

    /// Fractional pixel (col, row) for a model coordinate; centre of pixel
    /// (0, 0) is (0, 0).
    pub fn to_pixel(&self, x: f64, y: f64) -> (f64, f64) {
        (
            (x - self.origin_x) / self.scale_x - 0.5,
            (self.origin_y - y) / self.scale_y - 0.5,
        )
    }

    /// [west, south, east, north] in the raster's own CRS.
    pub fn bounds(&self, width: u32, height: u32) -> [f64; 4] {
        let west = self.origin_x;
        let east = self.origin_x + width as f64 * self.scale_x;
        let north = self.origin_y;
        let south = self.origin_y - height as f64 * self.scale_y;
        [west, south, east, north]
    }

    /// WGS84 bounds, for the client. Corners only: every supported CRS here
    /// is well behaved enough that the bbox of the four corners is the bbox.
    pub fn bounds_wgs84(&self, width: u32, height: u32) -> Option<[f64; 4]> {
        let [west, south, east, north] = self.bounds(width, height);
        let mut lons = Vec::new();
        let mut lats = Vec::new();
        for (x, y) in [(west, south), (west, north), (east, south), (east, north)] {
            let (lon, lat) = crate::geo_conv::to_lonlat(self.epsg, x, y).ok()?;
            lons.push(lon);
            lats.push(lat);
        }
        Some([
            lons.iter().copied().fold(f64::INFINITY, f64::min),
            lats.iter().copied().fold(f64::INFINITY, f64::min),
            lons.iter().copied().fold(f64::NEG_INFINITY, f64::max),
            lats.iter().copied().fold(f64::NEG_INFINITY, f64::max),
        ])
    }
}

/// The pixel window `(col0, row0, col1, row1)` — col1/row1 exclusive — that a
/// WGS84 bbox covers on this grid. Used to restrict derived products (indices,
/// clips) to the AOI. Falls back to the whole raster when the CRS cannot be
/// converted: a window computed in the wrong projection is worse than none.
pub fn aoi_pixel_window(
    georef: &GeoRef,
    width: u32,
    height: u32,
    bbox_wgs84: [f64; 4],
) -> (u32, u32, u32, u32) {
    let [west, south, east, north] = bbox_wgs84;
    let mut xs: Vec<f64> = Vec::with_capacity(4);
    let mut ys: Vec<f64> = Vec::with_capacity(4);
    for (lon, lat) in [(west, south), (east, south), (east, north), (west, north)] {
        match crate::geo_conv::from_lonlat(georef.epsg, lon, lat) {
            Ok((x, y)) => {
                xs.push(x);
                ys.push(y);
            }
            Err(_) => return (0, 0, width, height),
        }
    }
    let x_min = xs.iter().copied().fold(f64::INFINITY, f64::min);
    let x_max = xs.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let y_min = ys.iter().copied().fold(f64::INFINITY, f64::min);
    let y_max = ys.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let (col_a, row_a) = georef.to_pixel(x_min, y_max);
    let (col_b, row_b) = georef.to_pixel(x_max, y_min);
    let clamp = |value: f64, max: u32| value.clamp(0.0, max as f64) as u32;
    let col0 = clamp(col_a.floor(), width);
    let row0 = clamp(row_a.floor(), height);
    let col1 = clamp(col_b.ceil(), width).max(col0);
    let row1 = clamp(row_b.ceil(), height).max(row0);
    (col0, row0, col1, row1)
}

/// One decoded raster: per-band f64 samples, row-major, plus what the file
/// said about where it sits.
#[derive(Debug, Clone)]
pub struct Raster {
    pub width: u32,
    pub height: u32,
    /// One row-major sample grid per band.
    pub bands: Vec<Vec<f64>>,
    pub band_names: Vec<String>,
    pub georef: Option<GeoRef>,
}

impl Raster {
    pub fn band(&self, index: usize) -> Option<&[f64]> {
        self.bands.get(index).map(Vec::as_slice)
    }

    /// Resolve a band-picker value ("nir", "2", "red") to an index.
    pub fn band_index(&self, name: &str) -> Option<usize> {
        let wanted = name.trim().to_ascii_lowercase();
        if let Ok(one_based) = wanted.parse::<usize>() {
            return one_based.checked_sub(1).filter(|i| *i < self.bands.len());
        }
        self.band_names
            .iter()
            .position(|band| band.to_ascii_lowercase() == wanted)
    }

    pub fn is_nodata(&self, value: f64) -> bool {
        !value.is_finite()
            || self
                .georef
                .as_ref()
                .and_then(|g| g.nodata)
                .is_some_and(|nodata| value == nodata)
    }

    /// The value at integer (col, row) of a band, when inside and not NoData.
    pub fn sample(&self, band: usize, col: i64, row: i64) -> Option<f64> {
        if col < 0 || row < 0 || col >= self.width as i64 || row >= self.height as i64 {
            return None;
        }
        let value = *self
            .band(band)?
            .get(row as usize * self.width as usize + col as usize)?;
        if self.is_nodata(value) {
            None
        } else {
            Some(value)
        }
    }
}

fn samples(image: DecodingResult) -> Vec<f64> {
    match image {
        DecodingResult::U8(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::U16(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::U32(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::U64(values) => values.into_iter().map(|value| value as f64).collect(),
        DecodingResult::I8(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::I16(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::I32(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::I64(values) => values.into_iter().map(|value| value as f64).collect(),
        DecodingResult::F32(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::F64(values) => values,
    }
}

fn channels(color: &ColorType) -> usize {
    match color {
        ColorType::Gray(_) | ColorType::Palette(_) => 1,
        ColorType::GrayA(_) => 2,
        ColorType::RGB(_) | ColorType::YCbCr(_) => 3,
        ColorType::RGBA(_) | ColorType::CMYK(_) => 4,
    }
}

/// Conventional band names for colour-type files; numeric names otherwise.
pub fn band_names(color: &ColorType, count: usize) -> Vec<String> {
    match color {
        ColorType::RGB(_) => ["red", "green", "blue"]
            .iter()
            .take(count)
            .map(|s| s.to_string())
            .collect(),
        ColorType::RGBA(_) => ["red", "green", "blue", "alpha"]
            .iter()
            .take(count)
            .map(|s| s.to_string())
            .collect(),
        _ => (1..=count).map(|index| index.to_string()).collect(),
    }
}

fn flatten_doubles(value: tiff::decoder::ifd::Value, out: &mut Vec<f64>) {
    use tiff::decoder::ifd::Value::*;
    match value {
        Byte(v) => out.push(v as f64),
        Short(v) => out.push(v as f64),
        Signed(v) => out.push(v as f64),
        SignedBig(v) => out.push(v as f64),
        Unsigned(v) => out.push(v as f64),
        UnsignedBig(v) => out.push(v as f64),
        Float(v) => out.push(v as f64),
        Double(v) => out.push(v),
        List(values) => values.into_iter().for_each(|v| flatten_doubles(v, out)),
        Rational(num, den) => out.push(if den == 0 {
            0.0
        } else {
            num as f64 / den as f64
        }),
        RationalBig(num, den) => out.push(if den == 0 {
            0.0
        } else {
            num as f64 / den as f64
        }),
        SRational(num, den) => out.push(if den == 0 {
            0.0
        } else {
            num as f64 / den as f64
        }),
        SRationalBig(num, den) => out.push(if den == 0 {
            0.0
        } else {
            num as f64 / den as f64
        }),
        Ascii(_) | Ifd(_) | IfdBig(_) => {}
        _ => {}
    }
}

fn flatten_shorts(value: tiff::decoder::ifd::Value, out: &mut Vec<u16>) {
    use tiff::decoder::ifd::Value::*;
    match value {
        Byte(v) => out.push(v as u16),
        Short(v) => out.push(v),
        Signed(v) => out.push(v.clamp(0, u16::MAX as i32) as u16),
        SignedBig(v) => out.push(v.clamp(0, u16::MAX as i64) as u16),
        Unsigned(v) => out.push(u16::try_from(v).unwrap_or(u16::MAX)),
        UnsignedBig(v) => out.push(u16::try_from(v).unwrap_or(u16::MAX)),
        Float(v) => out.push(v.clamp(0.0, u16::MAX as f32) as u16),
        Double(v) => out.push(v.clamp(0.0, u16::MAX as f64) as u16),
        List(values) => values.into_iter().for_each(|v| flatten_shorts(v, out)),
        Rational(num, den) => out.push(if den == 0 {
            0
        } else {
            (num / den.max(1)) as u16
        }),
        RationalBig(num, den) => out.push(if den == 0 {
            0
        } else {
            (num / den.max(1)) as u16
        }),
        SRational(num, den) => out.push(if den == 0 {
            0
        } else {
            (num / den.max(1)).clamp(0, u16::MAX as i32) as u16
        }),
        SRationalBig(num, den) => out.push(if den == 0 {
            0
        } else {
            (num / den.max(1)).clamp(0, u16::MAX as i64) as u16
        }),
        Ascii(_) | Ifd(_) | IfdBig(_) => {}
        _ => {}
    }
}

fn tag_doubles(decoder: &mut Decoder<BufReader<std::fs::File>>, tag: Tag) -> Option<Vec<f64>> {
    let mut out = Vec::new();
    flatten_doubles(decoder.get_tag(tag).ok()?, &mut out);
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn tag_shorts(decoder: &mut Decoder<BufReader<std::fs::File>>, tag: Tag) -> Option<Vec<u16>> {
    let mut out = Vec::new();
    flatten_shorts(decoder.get_tag(tag).ok()?, &mut out);
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

/// The `GDAL_NODATA` tag as a number, when the file carries one.
fn nodata_value(decoder: &mut Decoder<BufReader<std::fs::File>>) -> Option<f64> {
    match decoder.get_tag(Tag::GdalNodata).ok()? {
        tiff::decoder::ifd::Value::Ascii(text) => {
            let trimmed = text.trim_matches('\0').trim();
            if trimmed.eq_ignore_ascii_case("nan") {
                Some(f64::NAN)
            } else {
                trimmed.parse::<f64>().ok()
            }
        }
        other => {
            let mut out = Vec::new();
            flatten_doubles(other, &mut out);
            out.first().copied()
        }
    }
}

/// EPSG from the GeoKey directory: key 3072 (projected) or 2048 (geographic),
/// value inline when the key's location field is 0.
fn epsg_from_geokeys(decoder: &mut Decoder<BufReader<std::fs::File>>) -> Option<u32> {
    let keys = tag_shorts(decoder, Tag::GeoKeyDirectoryTag)?;
    if keys.len() < 4 {
        return None;
    }
    let count = keys[3] as usize;
    let mut projected: Option<u32> = None;
    let mut geographic: Option<u32> = None;
    for index in 0..count {
        let base = 4 + index * 4;
        if base + 3 >= keys.len() {
            break;
        }
        let (key, location, _num, offset) =
            (keys[base], keys[base + 1], keys[base + 2], keys[base + 3]);
        if location != 0 {
            continue;
        }
        match key {
            3072 if offset != 0 => projected = Some(offset as u32),
            2048 if offset != 0 => geographic = Some(offset as u32),
            _ => {}
        }
    }
    projected.or(geographic)
}

/// Read only georeferencing (no pixels): what `scan` needs per layer.
pub fn read_georef(path: &Path) -> Option<GeoRef> {
    let file = std::fs::File::open(path).ok()?;
    let mut decoder = Decoder::new(BufReader::new(file)).ok()?;
    read_georef_from(&mut decoder)
}

fn read_georef_from(decoder: &mut Decoder<BufReader<std::fs::File>>) -> Option<GeoRef> {
    let scale = tag_doubles(decoder, Tag::ModelPixelScaleTag)?;
    let tie = tag_doubles(decoder, Tag::ModelTiepointTag)?;
    if scale.len() < 2 || tie.len() < 6 || scale[0] == 0.0 || scale[1] == 0.0 {
        return None;
    }
    // One tiepoint is the contract; extra tiepoints would describe a warped
    // grid this engine does not render.
    let epsg = epsg_from_geokeys(decoder).unwrap_or(4326);
    Some(GeoRef {
        epsg,
        // Tiepoint (I, J, K) is the raster coordinate of model point (X, Y, Z):
        // the top-left corner sits at X - I*scale_x, Y + J*scale_y.
        origin_x: tie[3] - tie[0] * scale[0],
        origin_y: tie[4] + tie[1] * scale[1],
        scale_x: scale[0],
        scale_y: scale[1],
        nodata: nodata_value(decoder),
    })
}

/// A cheap validity probe: dimensions + band count without decoding pixels.
pub fn probe(path: &Path) -> Option<(u32, u32, u32, String, Vec<String>)> {
    let file = std::fs::File::open(path).ok()?;
    let mut decoder = Decoder::new(BufReader::new(file)).ok()?;
    let (width, height) = decoder.dimensions().ok()?;
    let color = decoder.colortype().ok()?;
    let count = channels(&color) as u32;
    let dtype = match &color {
        ColorType::Gray(8)
        | ColorType::RGB(8)
        | ColorType::Palette(8)
        | ColorType::GrayA(8)
        | ColorType::RGBA(8) => "uint8",
        ColorType::Gray(16) | ColorType::RGB(16) | ColorType::GrayA(16) => "uint16",
        ColorType::Gray(32) | ColorType::GrayA(32) => "float32",
        _ => "other",
    };
    Some((
        width,
        height,
        count,
        dtype.to_string(),
        band_names(&color, count as usize),
    ))
}

/// Decode a whole raster into per-band f64 grids.
pub fn decode(path: &Path) -> Result<Raster, String> {
    let label = path.display().to_string();
    let file = std::fs::File::open(path).map_err(|e| format!("cannot open {label}: {e}"))?;
    let mut decoder = Decoder::new(BufReader::new(file))
        .map_err(|e| format!("{label} is not a readable TIFF: {e}"))?;
    let color = decoder
        .colortype()
        .map_err(|e| format!("{label} has no readable colour type: {e}"))?;
    let (width, height) = decoder
        .dimensions()
        .map_err(|e| format!("{label} has no raster dimensions: {e}"))?;
    let pixels = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| format!("{label} dimensions overflow"))?;
    if pixels == 0 || pixels > MAX_PIXELS {
        return Err(format!(
            "{label} has {pixels} pixels; accepted range is 1..={MAX_PIXELS}"
        ));
    }
    let band_count = channels(&color);
    let flat = match decoder.read_image() {
        Ok(image) => samples(image),
        Err(error) => match crate::unpredict::decode_float_horizontal(path) {
            // The file is the dialect the crate refuses (32-bit float with
            // horizontal prediction): read it here rather than telling the
            // operator their fetched DEM is unreadable.
            Ok(Some((w, h, band))) if (w, h) == (width, height) => {
                let georef = read_georef_from(&mut decoder);
                return Ok(Raster {
                    width,
                    height,
                    bands: vec![band],
                    band_names: band_names(&color, band_count),
                    georef,
                });
            }
            Ok(_) => return Err(format!("{label} could not be decoded: {error}")),
            Err(explained) => return Err(explained),
        },
    };
    if flat.len() < pixels * band_count {
        return Err(format!("{label} pixel count does not match its dimensions"));
    }
    let georef = read_georef_from(&mut decoder);
    let mut bands: Vec<Vec<f64>> = (0..band_count)
        .map(|_| Vec::with_capacity(pixels))
        .collect();
    for (index, value) in flat.iter().take(pixels * band_count).enumerate() {
        bands[index % band_count].push(*value);
    }
    for band in &bands {
        if band.len() != pixels {
            return Err(format!(
                "{label} band has {} pixels, expected {pixels}",
                band.len()
            ));
        }
    }
    Ok(Raster {
        width,
        height,
        bands,
        band_names: band_names(&color, band_count),
        georef,
    })
}

/// Hard ceiling for windowed reads: the tiff crate decodes whole images, so
/// the full native sample buffer exists for a moment before the window is
/// sliced out. This bounds that allocation.
const MAX_WINDOWED_PIXELS: usize = 400_000_000;

/// Decode only a pixel window `(col0, row0, col1, row1)` of a raster. The full
/// image is read once (the tiff crate has no partial reads), but only the
/// window is kept, and the returned georeferencing is shifted so pixel (0, 0)
/// of the result is the window's top-left corner.
pub fn decode_window(path: &Path, window: (u32, u32, u32, u32)) -> Result<Raster, String> {
    let label = path.display().to_string();
    let file = std::fs::File::open(path).map_err(|e| format!("cannot open {label}: {e}"))?;
    let mut decoder = Decoder::new(BufReader::new(file))
        .map_err(|e| format!("{label} is not a readable TIFF: {e}"))?;
    let color = decoder
        .colortype()
        .map_err(|e| format!("{label} has no readable colour type: {e}"))?;
    let (width, height) = decoder
        .dimensions()
        .map_err(|e| format!("{label} has no raster dimensions: {e}"))?;
    let pixels = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| format!("{label} dimensions overflow"))?;
    if pixels == 0 || pixels > MAX_WINDOWED_PIXELS {
        return Err(format!(
            "{label} has {pixels} pixels; windowed reads accept up to {MAX_WINDOWED_PIXELS}"
        ));
    }
    let band_count = channels(&color);
    let (mut col0, mut row0, mut col1, mut row1) = window;
    col0 = col0.min(width);
    row0 = row0.min(height);
    col1 = col1.clamp(col0, width);
    row1 = row1.clamp(row0, height);
    if col1 == col0 || row1 == row0 {
        return Err(format!(
            "{label}: the AOI window cols {col0}..{col1}, rows {row0}..{row1} is empty"
        ));
    }
    let image = match decoder.read_image() {
        Ok(image) => image,
        Err(error) => {
            return match crate::unpredict::decode_float_horizontal(path) {
                Ok(Some((w, h, band))) if (w, h) == (width, height) => {
                    let full = Raster {
                        width,
                        height,
                        bands: vec![band],
                        band_names: band_names(&color, band_count),
                        georef: read_georef_from(&mut decoder),
                    };
                    Ok(cut_window(&full, (col0, row0, col1, row1)))
                }
                Ok(_) => Err(format!("{label} could not be decoded: {error}")),
                Err(explained) => Err(explained),
            };
        }
    };
    let georef = read_georef_from(&mut decoder);

    let extract = |band: usize| -> Vec<f64> {
        let win_w = (col1 - col0) as usize;
        let win_h = (row1 - row0) as usize;
        let mut out = Vec::with_capacity(win_w * win_h);
        macro_rules! collect_window {
            ($values:expr) => {{
                let values: &[_] = $values;
                for row in row0..row1 {
                    for col in col0..col1 {
                        let index =
                            (row as usize * width as usize + col as usize) * band_count + band;
                        out.push(values[index] as f64);
                    }
                }
            }};
        }
        match &image {
            DecodingResult::U8(values) => collect_window!(values),
            DecodingResult::U16(values) => collect_window!(values),
            DecodingResult::U32(values) => collect_window!(values),
            DecodingResult::U64(values) => collect_window!(values),
            DecodingResult::I8(values) => collect_window!(values),
            DecodingResult::I16(values) => collect_window!(values),
            DecodingResult::I32(values) => collect_window!(values),
            DecodingResult::I64(values) => collect_window!(values),
            DecodingResult::F32(values) => collect_window!(values),
            DecodingResult::F64(values) => collect_window!(values),
        }
        out
    };
    let bands: Vec<Vec<f64>> = (0..band_count).map(extract).collect();

    let georef = georef.map(|mut g| {
        g.origin_x += col0 as f64 * g.scale_x;
        g.origin_y += row0 as f64 * g.scale_y;
        g
    });
    Ok(Raster {
        width: col1 - col0,
        height: row1 - row0,
        bands,
        band_names: band_names(&color, band_count),
        georef,
    })
}

/// Cut `(col0, row0, col1, row1)` out of a decoded raster, shifting its
/// georeferencing so pixel (0, 0) of the result is the window's top-left.
fn cut_window(full: &Raster, window: (u32, u32, u32, u32)) -> Raster {
    let (col0, row0, col1, row1) = window;
    let width = (col1 - col0) as usize;
    let bands = full
        .bands
        .iter()
        .map(|band| {
            let mut out = Vec::with_capacity(width * (row1 - row0) as usize);
            for row in row0..row1 {
                for col in col0..col1 {
                    out.push(band[row as usize * full.width as usize + col as usize]);
                }
            }
            out
        })
        .collect();
    let georef = full.georef.clone().map(|mut g| {
        g.origin_x += f64::from(col0) * g.scale_x;
        g.origin_y += f64::from(row0) * g.scale_y;
        g
    });
    Raster {
        width: width as u32,
        height: row1 - row0,
        bands,
        band_names: full.band_names.clone(),
        georef,
    }
}

// ---------------------------------------------------------------------------
// GeoTIFF writing (single-band float32, uncompressed, classic TIFF)
// ---------------------------------------------------------------------------

fn put_u16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn put_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

struct Entry {
    tag: u16,
    ty: u16,
    count: u32,
    /// Inline 4-byte field, or the offset when the value does not fit.
    field: u32,
}

fn entry_inline(tag: u16, ty: u16, count: u32, inline: [u8; 4]) -> Entry {
    Entry {
        tag,
        ty,
        count,
        field: u32::from_le_bytes(inline),
    }
}

fn short_entry(tag: u16, value: u16) -> Entry {
    entry_inline(
        tag,
        3,
        1,
        [value.to_le_bytes()[0], value.to_le_bytes()[1], 0, 0],
    )
}

fn long_entry(tag: u16, value: u32) -> Entry {
    entry_inline(tag, 4, 1, value.to_le_bytes())
}

/// Write a single-band float32 GeoTIFF. `georef` of `None` writes a plain
/// TIFF; `Some` writes pixel-scale, tiepoint, CRS-key and NoData tags so
/// the file can be drawn where it belongs.
pub fn write_geotiff_f32(
    path: &Path,
    width: u32,
    height: u32,
    values: &[f32],
    georef: Option<&GeoRef>,
) -> std::io::Result<()> {
    if values.len() != width as usize * height as usize {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "pixel count does not match dimensions",
        ));
    }
    let nodata_text: &[u8] = b"nan\0";
    // External payloads, in write order after the IFD.
    let mut external: Vec<u8> = Vec::new();
    // IFD entry count: 256,257,258,259,262,273,277,278,279,284,339 = 11,
    // plus the four GeoTIFF tags when georeferenced.
    let entry_count: u16 = if georef.is_some() { 15 } else { 11 };
    let ifd_size = 2 + entry_count as usize * 12 + 4;
    let external_start = 8 + ifd_size;

    let alloc = |bytes: &[u8], external: &mut Vec<u8>| -> u32 {
        let offset = (external_start + external.len()) as u32;
        external.extend_from_slice(bytes);
        if external.len() % 2 == 1 {
            external.push(0);
        }
        offset
    };

    let (scale_off, tie_off, geokey_off, nodata_off);
    if let Some(g) = georef {
        let mut scale_bytes = Vec::new();
        for v in [g.scale_x, g.scale_y, 0.0] {
            scale_bytes.extend_from_slice(&v.to_le_bytes());
        }
        scale_off = alloc(&scale_bytes, &mut external);
        let mut tie_bytes = Vec::new();
        for v in [0.0, 0.0, 0.0, g.origin_x, g.origin_y, 0.0] {
            tie_bytes.extend_from_slice(&v.to_le_bytes());
        }
        tie_off = alloc(&tie_bytes, &mut external);
        let crs_key: u16 = if g.epsg == 4326 { 2048 } else { 3072 };
        let mut geokey_bytes = Vec::new();
        for v in [
            1u16,
            1,
            0,
            3,
            1024,
            0,
            1,
            1,
            crs_key,
            0,
            1,
            g.epsg as u16,
            1025,
            0,
            1,
            1,
        ] {
            geokey_bytes.extend_from_slice(&v.to_le_bytes());
        }
        geokey_off = alloc(&geokey_bytes, &mut external);
        // 4 bytes exactly: the value field *is* the storage, no offset.
        nodata_off = u32::from_le_bytes([
            nodata_text[0],
            nodata_text[1],
            nodata_text[2],
            nodata_text[3],
        ]);
    } else {
        scale_off = 0;
        tie_off = 0;
        geokey_off = 0;
        nodata_off = 0;
    }

    let strip_offset = (external_start + external.len()) as u32;
    let strip_bytes = (values.len() * 4) as u32;

    let mut entries: Vec<Entry> = vec![
        long_entry(256, width),
        long_entry(257, height),
        short_entry(258, 32),
        short_entry(259, 1),
        short_entry(262, 1),
        long_entry(273, strip_offset),
        short_entry(277, 1),
        long_entry(278, height),
        long_entry(279, strip_bytes),
        short_entry(284, 1),
        short_entry(339, 3),
    ];
    if georef.is_some() {
        entries.push(entry_inline(33550, 12, 3, scale_off.to_le_bytes()));
        entries.push(entry_inline(33922, 12, 6, tie_off.to_le_bytes()));
        entries.push(entry_inline(34735, 3, 16, geokey_off.to_le_bytes()));
        entries.push(entry_inline(
            42113,
            2,
            nodata_text.len() as u32,
            nodata_off.to_le_bytes(),
        ));
    }
    entries.sort_by_key(|e| e.tag);

    let mut out: Vec<u8> = Vec::with_capacity(8 + ifd_size + external.len() + strip_bytes as usize);
    out.extend_from_slice(b"II");
    put_u16(&mut out, 42);
    put_u32(&mut out, 8);
    put_u16(&mut out, entry_count);
    for entry in &entries {
        put_u16(&mut out, entry.tag);
        put_u16(&mut out, entry.ty);
        put_u32(&mut out, entry.count);
        put_u32(&mut out, entry.field);
    }
    put_u32(&mut out, 0);
    out.extend_from_slice(&external);
    for value in values {
        out.extend_from_slice(&value.to_le_bytes());
    }
    std::fs::write(path, out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("engine-raster-{name}-{}", std::process::id()))
    }

    #[test]
    fn decode_window_keeps_only_the_window_and_shifts_the_georef() {
        let path = temp("window");
        let georef = GeoRef {
            epsg: 4326,
            origin_x: 29.7,
            origin_y: -19.3,
            scale_x: 0.01,
            scale_y: 0.01,
            nodata: Some(f64::NAN),
        };
        let values: Vec<f32> = (0..16).map(|i| i as f32).collect();
        write_geotiff_f32(&path, 4, 4, &values, Some(&georef)).expect("write");

        let windowed = decode_window(&path, (1, 1, 3, 3)).expect("window");
        assert_eq!((windowed.width, windowed.height), (2, 2));
        // Window pixel (0, 0) = source pixel (col 1, row 1) = 5.
        assert_eq!(windowed.bands[0], vec![5.0, 6.0, 9.0, 10.0]);
        let g = windowed.georef.expect("shifted georef");
        assert!((g.origin_x - 29.71).abs() < 1e-9);
        assert!((g.origin_y - -19.29).abs() < 1e-9);

        // An empty window is an error, not a silent full read.
        assert!(decode_window(&path, (3, 3, 3, 4)).is_err());
        // A window clamped past the edge reads what exists.
        let clamped = decode_window(&path, (3, 3, 99, 99)).expect("clamped");
        assert_eq!((clamped.width, clamped.height), (1, 1));
        assert_eq!(clamped.bands[0], vec![15.0]);

        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn a_written_geotiff_reads_back_with_its_georeferencing() {
        let path = temp("roundtrip");
        let georef = GeoRef {
            epsg: 32735,
            origin_x: 555_000.0,
            origin_y: -2_160_000.0,
            scale_x: 30.0,
            scale_y: 30.0,
            nodata: Some(f64::NAN),
        };
        let values: Vec<f32> = (0..12).map(|i| i as f32 / 10.0).collect();
        write_geotiff_f32(&path, 4, 3, &values, Some(&georef)).expect("write");
        let raster = decode(&path).expect("decode");
        assert_eq!((raster.width, raster.height), (4, 3));
        assert_eq!(raster.bands[0][5], values[5] as f64);
        let back = raster.georef.expect("georef");
        assert_eq!(back.epsg, 32735);
        assert_eq!(back.origin_x, 555_000.0);
        assert_eq!(back.origin_y, -2_160_000.0);
        assert_eq!(back.scale_x, 30.0);
        assert!(
            back.nodata.is_some_and(|v| v.is_nan()),
            "nodata {:?}",
            back.nodata
        );
        let (col, row) = back.to_pixel(555_000.0 + 15.0, -2_160_000.0 - 15.0);
        assert_eq!((col, row), (0.0, 0.0));
        let bounds = back.bounds(4, 3);
        assert_eq!(bounds, [555_000.0, -2_160_090.0, 555_120.0, -2_160_000.0]);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn an_ungeoreferenced_write_is_a_plain_tiff() {
        let path = temp("plain");
        write_geotiff_f32(&path, 2, 2, &[0.1, 0.2, 0.3, 0.4], None).expect("write");
        let raster = decode(&path).expect("decode");
        assert!(raster.georef.is_none());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn the_aoi_window_covers_the_bbox_in_pixels() {
        let georef = GeoRef {
            epsg: 4326,
            origin_x: 29.7,
            origin_y: -19.3,
            scale_x: 0.01,
            scale_y: 0.01,
            nodata: None,
        };
        // The bbox that is the whole raster covers every pixel.
        assert_eq!(
            aoi_pixel_window(&georef, 10, 10, [29.7, -19.4, 29.8, -19.3]),
            (0, 0, 10, 10)
        );
        // The western half covers columns 0..5.
        assert_eq!(
            aoi_pixel_window(&georef, 10, 10, [29.7, -19.4, 29.75, -19.3]),
            (0, 0, 5, 10)
        );
        // A bbox entirely east of the raster is an empty window, not a panic.
        assert_eq!(
            aoi_pixel_window(&georef, 10, 10, [29.9, -19.4, 30.0, -19.3]),
            (10, 0, 10, 10)
        );
    }

    /// A TIFF the `tiff` crate refuses: 32-bit float, Predictor 2, one band.
    ///
    /// Written by hand because no writer in this tree emits that dialect — and
    /// the point of the reader is a file the provider sends, not one we made.
    /// `tile` of `None` writes strips; `lzw` picks LZW over no compression.
    fn write_float_predictor(
        path: &Path,
        width: u32,
        height: u32,
        values: &[f32],
        tile: Option<(u32, u32)>,
        lzw: bool,
    ) {
        assert_eq!(values.len() as u32, width * height);

        // Chunks: a grid of full-size padded tiles, or one strip per row. Both
        // always have two or more chunks, so the offset array is a real array
        // rather than the single inline value TIFF allows.
        let (chunk_w, chunk_h, across, down) = match tile {
            Some((tw, th)) => (tw, th, width.div_ceil(tw), height.div_ceil(th)),
            None => (width, 1, 1, height.max(2)),
        };
        let mut chunks: Vec<Vec<u8>> = Vec::new();
        for index in 0..(across * down) {
            let (cx, cy) = if tile.is_some() {
                ((index % across) * chunk_w, (index / across) * chunk_h)
            } else {
                (0, index * chunk_h)
            };
            // Each stored sample is the difference from the one before it in
            // its row, on the bit pattern — what Predictor 2 means.
            let mut raw = Vec::with_capacity((chunk_w * chunk_h * 4) as usize);
            for row in 0..chunk_h {
                let mut previous: u32 = 0;
                for sample in 0..chunk_w {
                    let (x, y) = (cx + sample, cy + row);
                    let value = if x < width && y < height {
                        values[(y * width + x) as usize]
                    } else {
                        f32::from_bits(previous)
                    };
                    let bits = value.to_bits();
                    raw.extend_from_slice(&bits.wrapping_sub(previous).to_le_bytes());
                    previous = bits;
                }
            }
            chunks.push(if lzw {
                weezl::encode::Encoder::with_tiff_size_switch(weezl::BitOrder::Msb, 8)
                    .encode(&raw)
                    .expect("LZW encode")
            } else {
                raw
            });
        }
        assert!(
            chunks.len() > 1,
            "the fixture keeps its offsets in an array"
        );

        // Classic little-endian TIFF: header, one IFD (tags ascending, as the
        // format requires), the two offset arrays, then the chunk bytes.
        let (offsets_tag, counts_tag) = match tile {
            Some(_) => (324u16, 325u16),
            None => (273u16, 279u16),
        };
        let mut entries: Vec<(u16, u16, u32, u32)> = vec![
            (256, 4, 1, width),                   // ImageWidth
            (257, 4, 1, height),                  // ImageLength
            (258, 3, 1, 32),                      // BitsPerSample
            (259, 3, 1, if lzw { 5 } else { 1 }), // Compression: LZW or none
            (262, 3, 1, 1),                       // Photometric: BlackIsZero
            (277, 3, 1, 1),                       // SamplesPerPixel
            (284, 3, 1, 1),                       // PlanarConfiguration: chunky
            (317, 3, 1, 2),                       // Predictor: horizontal
            (339, 3, 1, 3),                       // SampleFormat: IEEE float
            (offsets_tag, 4, chunks.len() as u32, 0),
            (counts_tag, 4, chunks.len() as u32, 0),
        ];
        match tile {
            Some((tw, th)) => {
                entries.push((322, 4, 1, tw)); // TileWidth
                entries.push((323, 4, 1, th)); // TileLength
            }
            None => entries.push((278, 4, 1, chunk_h)), // RowsPerStrip
        }
        entries.sort_by_key(|(tag, ..)| *tag);

        let ifd_size = 2 + 12 * entries.len() as u32 + 4;
        let offsets_at = 8 + ifd_size;
        let counts_at = offsets_at + 4 * chunks.len() as u32;
        let payload_at = counts_at + 4 * chunks.len() as u32;
        for entry in entries.iter_mut() {
            match entry.0 {
                tag if tag == offsets_tag => entry.3 = offsets_at,
                tag if tag == counts_tag => entry.3 = counts_at,
                _ => {}
            }
        }

        let mut out: Vec<u8> = Vec::new();
        out.extend_from_slice(b"II");
        out.extend_from_slice(&42u16.to_le_bytes());
        out.extend_from_slice(&8u32.to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        for (tag, typ, count, value) in &entries {
            out.extend_from_slice(&tag.to_le_bytes());
            out.extend_from_slice(&typ.to_le_bytes());
            out.extend_from_slice(&count.to_le_bytes());
            out.extend_from_slice(&value.to_le_bytes());
        }
        out.extend_from_slice(&0u32.to_le_bytes()); // no next IFD
        let mut at = payload_at;
        for chunk in &chunks {
            out.extend_from_slice(&at.to_le_bytes());
            at += chunk.len() as u32;
        }
        for chunk in &chunks {
            out.extend_from_slice(&(chunk.len() as u32).to_le_bytes());
        }
        for chunk in &chunks {
            out.extend_from_slice(chunk);
        }
        assert_eq!(out.len() as u32, at, "fixture layout is what it claims");
        std::fs::write(path, out).expect("write fixture");
    }

    #[test]
    fn reads_float_tiffs_the_tiff_crate_refuses() {
        // The providers send LZW + Predictor 2 float GeoTIFFs, and `tiff` 0.9
        // answers `HorizontalPredictor` instead of pixels. Both layouts it uses
        // are covered: a striped file and a tiled one, LZW and uncompressed.
        let values: Vec<f32> = (0..12).map(|i| i as f32 * 0.25).collect();
        for (name, tile, lzw) in [
            ("strip-none", None, false),
            ("strip-lzw", None, true),
            ("tile-none", Some((2u32, 2u32)), false),
            ("tile-lzw", Some((2u32, 2u32)), true),
        ] {
            let path = temp(name);
            write_float_predictor(&path, 4, 3, &values, tile, lzw);
            let raster = decode(&path).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!((raster.width, raster.height), (4, 3), "{name}");
            assert_eq!(raster.bands.len(), 1, "{name}");
            let got: Vec<f32> = raster.bands[0].iter().map(|v| *v as f32).collect();
            assert_eq!(got, values, "{name}");

            // A window over the same file goes through the same reader.
            let windowed =
                decode_window(&path, (1, 1, 3, 3)).unwrap_or_else(|e| panic!("{name} window: {e}"));
            let expected: Vec<f32> = vec![values[5], values[6], values[9], values[10]];
            let got: Vec<f32> = windowed.bands[0].iter().map(|v| *v as f32).collect();
            assert_eq!(got, expected, "{name} window");
            std::fs::remove_file(&path).ok();
        }
    }

    #[test]
    fn a_float_tiff_keeps_its_nan_and_its_shape() {
        // NoData is part of the data: a decoder that turned NaN into 0 would
        // hand a method a confidently wrong surface.
        let values = vec![f32::NAN, 2.0f32, 3.0, 4.0];
        let path = temp("nan");
        // Two tiles of two samples, so the NaN sits inside a prediction chain
        // with a real neighbour on its right.
        write_float_predictor(&path, 4, 1, &values, Some((2, 1)), true);
        let raster = decode(&path).expect("decode");
        // Only index 0 was NaN: the prediction chain must not smear it across
        // its neighbours, which a byte-wise mistake there would.
        assert!(raster.bands[0][0].is_nan());
        assert!((raster.bands[0][1] - 2.0).abs() < 1e-6);
        assert!((raster.bands[0][2] - 3.0).abs() < 1e-6);
        assert!((raster.bands[0][3] - 4.0).abs() < 1e-6);
        std::fs::remove_file(&path).ok();
    }
}

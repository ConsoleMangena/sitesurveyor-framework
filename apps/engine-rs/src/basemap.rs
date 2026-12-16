//! An offline basemap: the workspace's own DEM, drawn as shaded relief.
//!
//! The map's street and satellite basemaps are tiles from Esri and OSM, which
//! is fine in the office and useless in the field. The DEM that was fetched for
//! the analysis is on disk, so the relief an operator navigates by can be drawn
//! from it with no network at all — and it is the same ground the survey is
//! about, not a picture of it from a satellite.
//!
//! The shading is the one [`crate::derive::hillshade`] already computes, so this
//! module adds only what turns a 0..1 surface into something a map can draw: a
//! grey ramp with a floor, transparency where the DEM has a hole, and a size a
//! browser will accept. Nothing here is a measurement, and the floor is the
//! clearest sign of that — a shadow is still ground, so the darkest grey is a
//! quarter of the ramp rather than black, which on a map reads as a missing
//! tile.

use crate::raster::Raster;

/// The narrowest and widest image the relief is drawn at. Below the lower bound
/// the AOI is a thumbnail nobody can navigate by; above the upper one the PNG is
/// larger than the screen it is drawn on and takes seconds to encode, because the
/// encoder stores its rows uncompressed.
const MIN_SIDE: u32 = 64;
const MAX_SIDE: u32 = 2048;

/// The darkest grey in the image, as a fraction of the ramp.
const FLOOR: f64 = 0.25;

/// The sun the relief is lit by: north-west at 45 degrees above the horizon, the
/// cartographer's convention. A knob lit from the south-east reads as a hollow —
/// the eye takes the light as coming from above.
const AZIMUTH_DEG: f64 = 315.0;
const ALTITUDE_DEG: f64 = 45.0;

/// Shaded relief as an RGBA PNG, with the AOI's extent left to the caller (the
/// image carries no georeferencing; the layer's own bounds place it).
///
/// The longer side is held to `max_side`, clamped to 64..=2048; a DEM already
/// smaller than that is not enlarged, since stretching the relief would add no
/// ground and only interpolate what is there. The shade itself is computed at
/// the DEM's own resolution and then subsampled by nearest, so the cost is the
/// DEM's pixel count, not the image's.
///
/// A pixel the DEM did not measure — off the grid, non-finite, or the file's
/// NoData — is fully transparent. That includes the ring of pixels beside a
/// hole: a hillshade needs its neighbours, so a pixel whose neighbourhood is
/// incomplete has no gradient to shade with. Everything else is opaque grey,
/// with the channels equal so the image is colour-neutral under a tint.
pub fn relief_png(dem: &Raster, max_side: u32) -> Result<Vec<u8>, String> {
    let (width, height, rgba) = relief_rgba(dem, max_side)?;
    Ok(crate::png::encode_rgba(width, height, &rgba))
}

/// The relief's pixels, before encoding: the size it was drawn at and its RGBA
/// buffer.
///
/// Split out from [`relief_png`] so a test can read the pixels without decoding
/// the PNG this engine writes.
fn relief_rgba(dem: &Raster, max_side: u32) -> Result<(u32, u32, Vec<u8>), String> {
    if dem.width == 0 || dem.height == 0 {
        return Err(format!(
            "the DEM is {}×{} pixels, so there is no relief to draw",
            dem.width, dem.height
        ));
    }
    let shade = crate::derive::hillshade(dem, cell_size(dem), AZIMUTH_DEG, ALTITUDE_DEG)?;
    let illumination = shade
        .band(0)
        .ok_or_else(|| "the hillshade came back without a band".to_string())?;

    let (width, height) = scaled(dem.width, dem.height, max_side.clamp(MIN_SIDE, MAX_SIDE));
    let stride = dem.width as usize;
    let mut rgba = Vec::with_capacity(width as usize * height as usize * 4);
    for row in 0..height {
        let source_row = source_index(row, height, dem.height);
        for col in 0..width {
            let source_col = source_index(col, width, dem.width);
            // Missing rather than panicking if the shade were ever short of the
            // DEM it came from; a hole is a hole either way.
            let value = illumination
                .get(source_row * stride + source_col)
                .copied()
                .unwrap_or(f64::NAN);
            if value.is_finite() {
                let level = grey(value);
                rgba.extend_from_slice(&[level, level, level, 255]);
            } else {
                // The colour of a pixel with no measurement: zeroes, and an
                // alpha that keeps the layer under it visible.
                rgba.extend_from_slice(&[0, 0, 0, 0]);
            }
        }
    }
    Ok((width, height, rgba))
}

/// One illumination value as a grey level: `FLOOR` at 0, 255 at 1, so a shadow
/// is dark grey and a lit slope can still reach white.
fn grey(illumination: f64) -> u8 {
    let level = FLOOR + (1.0 - FLOOR) * illumination.clamp(0.0, 1.0);
    (level * 255.0).round() as u8
}

/// The image size for a `width`×`height` DEM whose longer side is held to
/// `side`. The aspect ratio is kept; nothing is ever enlarged.
fn scaled(width: u32, height: u32, side: u32) -> (u32, u32) {
    let longest = width.max(height);
    if longest <= side {
        return (width, height);
    }
    let factor = side as f64 / longest as f64;
    let resize = |length: u32| ((length as f64 * factor).round() as u32).max(1);
    (resize(width), resize(height))
}

/// The source pixel an output pixel reads, nearest: the centre of the output
/// pixel falls inside one source pixel, and that pixel's value is the whole of
/// the answer. Clamped to the last centre so rounding cannot step off the grid.
fn source_index(out: u32, out_side: u32, source_side: u32) -> usize {
    let ratio = source_side as f64 / out_side as f64;
    let index = ((out as f64 + 0.5) * ratio).floor() as i64;
    index.clamp(0, source_side as i64 - 1) as usize
}

/// Metres per cell, from the raster's own georeferencing.
///
/// A projected raster already counts in metres, so its pixel scale is the cell.
/// A geographic one does not: a degree of longitude is shorter than a degree of
/// latitude away from the equator, and the slope of a DEM read in degrees is out
/// by that factor. Both axes are converted at the raster's mid-latitude and
/// averaged, because the hillshade takes one cell for both — an average is the
/// one number that does not exaggerate the slope along either axis. Near the
/// poles one cell cannot stand for both, and the shading gets smoother than the
/// ground; a relief is drawn to navigate by, not to measure off.
///
/// A DEM with no georeferencing is read at 30 m, the Copernicus DEM's own cell.
fn cell_size(dem: &Raster) -> f64 {
    match &dem.georef {
        Some(georef) if georef.epsg == 4326 => {
            let mid_lat = georef.origin_y - 0.5 * dem.height as f64 * georef.scale_y;
            let east_west = georef.scale_x.abs() * 111_320.0 * mid_lat.to_radians().cos();
            let north_south = georef.scale_y.abs() * 110_540.0;
            (east_west + north_south) * 0.5
        }
        // A non-positive or non-finite scale is refused by `hillshade` by name;
        // substituting a default here would hide a georeferencing the file got
        // wrong.
        Some(georef) => georef.scale_x.abs(),
        None => 30.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::raster::GeoRef;

    fn georef(epsg: u32, scale: f64) -> GeoRef {
        GeoRef {
            epsg,
            origin_x: 500_000.0,
            origin_y: 8_000_000.0,
            scale_x: scale,
            scale_y: scale,
            nodata: None,
        }
    }

    fn dem(width: u32, height: u32, values: Vec<f64>, reference: Option<GeoRef>) -> Raster {
        Raster {
            width,
            height,
            bands: vec![values],
            band_names: vec!["elevation".to_string()],
            georef: reference,
        }
    }

    /// The size in the IHDR, read straight out of the encoded PNG: a signature
    /// this encoder got wrong would show up here before any pixel check.
    fn dimensions(png: &[u8]) -> (u32, u32) {
        assert_eq!(
            &png[0..8],
            &[137, 80, 78, 71, 13, 10, 26, 10],
            "PNG signature"
        );
        assert_eq!(&png[12..16], b"IHDR");
        let at = |offset: usize| {
            u32::from_be_bytes([
                png[offset],
                png[offset + 1],
                png[offset + 2],
                png[offset + 3],
            ])
        };
        (at(16), at(20))
    }

    #[test]
    fn a_flat_dem_is_one_uniform_grey() {
        // Flat ground under a 45-degree sun comes back at sin(45) = 0.71, which
        // the 0.25 floor lifts to about 199 of 255 — light grey, and even, which
        // is the claim here.
        let flat = dem(8, 6, vec![1200.0; 48], Some(georef(32735, 30.0)));

        let png = relief_png(&flat, 1024).expect("a flat DEM still has relief");
        assert_eq!(dimensions(&png), (8, 6), "a small DEM is not enlarged");

        let (width, height, rgba) = relief_rgba(&flat, 1024).expect("relief pixels");
        assert_eq!((width, height), (8, 6));
        let first = [rgba[0], rgba[1], rgba[2], rgba[3]];
        for pixel in rgba.chunks(4) {
            assert_eq!(pixel, first, "flat ground must shade evenly");
        }
        assert_eq!(first[0], first[1], "grey, so the channels are equal");
        assert_eq!(first[1], first[2], "grey, so the channels are equal");
        assert_eq!(first[3], 255, "a measured pixel is opaque");
        assert!(first[0] >= 64, "the floor keeps flat ground off black");
        assert!(first[0] < 255, "one sun does not blow the tile out");
    }

    #[test]
    fn a_ridge_varies_left_to_right() {
        // A plane shades evenly — Horn's kernel reproduces a plane exactly — so
        // the variation this reads is a change in slope: ground rising to the
        // east up to the ridge, falling away after it.
        let width = 9;
        let mut values = Vec::new();
        for _ in 0..5 {
            for col in 0..width {
                let height_m = if col <= 4 {
                    100.0 + 20.0 * col as f64
                } else {
                    100.0 + 20.0 * (8 - col) as f64
                };
                values.push(height_m);
            }
        }
        let ridge = dem(width, 5, values, Some(georef(32735, 30.0)));

        let (out_width, out_height, rgba) = relief_rgba(&ridge, 1024).expect("relief pixels");
        assert_eq!((out_width, out_height), (width, 5));
        let level = |col: usize, row: usize| rgba[(row * out_width as usize + col) * 4];

        let west = level(0, 2);
        let east = level(8, 2);
        assert_ne!(
            west, east,
            "the two sides of the ridge must not shade alike"
        );
        assert!(
            west > east,
            "the slope facing the north-west sun is the brighter one: west {west}, east {east}"
        );
        for row in 0..out_height as usize {
            assert_eq!(level(0, row), west, "the DEM does not vary south to north");
        }
        for pixel in rgba.chunks(4) {
            assert!(
                pixel[0] >= 64,
                "the floor keeps even a shadowed slope off black"
            );
        }
    }

    #[test]
    fn a_hole_in_the_dem_is_transparent() {
        const HOLE: usize = 12; // row 2, col 2 of a five-wide grid
        let mut values = vec![500.0; 25];
        values[HOLE] = f64::NAN;
        let with_hole = dem(5, 5, values, Some(georef(32735, 30.0)));

        let (width, height, rgba) = relief_rgba(&with_hole, 1024).expect("relief pixels");
        assert_eq!((width, height), (5, 5));
        let pixel = |col: usize, row: usize| {
            let at = (row * width as usize + col) * 4;
            [rgba[at], rgba[at + 1], rgba[at + 2], rgba[at + 3]]
        };

        assert_eq!(pixel(2, 2)[3], 0, "a pixel the DEM never measured");
        // The shading needs the eight neighbours, so the ring around the hole
        // has no gradient either.
        assert_eq!(
            pixel(1, 1)[3],
            0,
            "a pixel with a hole in its neighbourhood"
        );
        assert_eq!(pixel(0, 0)[3], 255, "the rest of the DEM stays opaque");
        assert_eq!(pixel(4, 4)[3], 255, "the rest of the DEM stays opaque");
    }

    #[test]
    fn max_side_is_clamped_to_the_image_range() {
        let ground = dem(200, 100, vec![300.0; 20_000], Some(georef(32735, 30.0)));

        let tiny = relief_png(&ground, 1).expect("clamped up to the minimum side");
        assert_eq!(dimensions(&tiny), (64, 32), "the aspect ratio is kept");

        let huge = relief_png(&ground, 100_000).expect("clamped down to the maximum side");
        assert_eq!(
            dimensions(&huge),
            (200, 100),
            "a DEM under the ceiling is drawn at its own size"
        );
    }

    #[test]
    fn an_empty_dem_is_an_error() {
        let empty = dem(0, 0, Vec::new(), None);

        let error = relief_png(&empty, 1024).expect_err("an empty DEM has nothing to shade with");

        assert!(error.contains("0×0"), "the error names the shape: {error}");
    }
}

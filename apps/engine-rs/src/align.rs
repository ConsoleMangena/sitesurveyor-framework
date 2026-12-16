//! Putting rasters that arrived on different grids onto one grid.
//!
//! A fetch brings back what each coverage publishes at: Sentinel-2 at 10 m,
//! ESA WorldCover at 10 m, Copernicus DEM at 30 m. A method that mixes them has
//! to read one grid, so the engine resamples the others onto it — nearest for a
//! categorical mask (a land-cover class must not be averaged into 3.5), bilinear
//! for a continuous surface (a DEM interpolated by nearest is a staircase).
//!
//! The transform goes through WGS84 because that is the one CRS every source
//! and the AOI can agree on: target pixel centre → lon/lat → source pixel. A
//! pair of CRSs `geo_conv` cannot convert is refused by name rather than
//! silently misplaced.
//!
//! Three rules decide the values, and all three are deliberately blunt:
//!
//! - Off the source grid — a fractional pixel below -0.5 or above `width - 0.5`
//!   — is NaN, never the edge value repeated. A mask stretched out to the AOI by
//!   repetition would claim land cover the source never saw.
//! - A bilinear sample needs all four surrounding centres. If one is missing the
//!   result is missing: renormalising over the other three would invent a value
//!   from a neighbourhood the source does not have. Between the outer centres
//!   and the edge of the grid there is no fourth sample to miss, so the nearest
//!   centre is used rather than NaN.
//! - NoData (`georef.nodata`) is missing, and missing is NaN. That is also what
//!   makes [`mosaic`] work: a hole is a NaN, and a later tile only fills NaNs.

use crate::raster::{GeoRef, Raster};

/// The grid a resample targets: a CRS, a top-left corner, a pixel size and a
/// shape — the same four things a `GeoRef` plus a width and height describe.
#[derive(Debug, Clone, PartialEq)]
pub struct Grid {
    pub epsg: u32,
    pub origin_x: f64,
    pub origin_y: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    pub width: u32,
    pub height: u32,
}

impl Grid {
    /// The grid a raster already sits on. A file without georeferencing has no
    /// grid to name, and says so instead of guessing the AOI.
    pub fn from_raster(raster: &Raster) -> Result<Grid, String> {
        let georef = raster
            .georef
            .as_ref()
            .ok_or_else(|| "the raster carries no georeferencing, so it has no grid".to_string())?;
        Ok(Grid {
            epsg: georef.epsg,
            origin_x: georef.origin_x,
            origin_y: georef.origin_y,
            scale_x: georef.scale_x,
            scale_y: georef.scale_y,
            width: raster.width,
            height: raster.height,
        })
    }

    /// [west, south, east, north] in the grid's own CRS.
    pub fn bounds(&self) -> [f64; 4] {
        [
            self.origin_x,
            self.origin_y - self.height as f64 * self.scale_y,
            self.origin_x + self.width as f64 * self.scale_x,
            self.origin_y,
        ]
    }
}

/// How a resample reads a source pixel: `Nearest` for classes and masks,
/// `Bilinear` for continuous surfaces.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Knob {
    Nearest,
    Bilinear,
}

/// True when two grids are the same grid, to a tolerance that survives the
/// floating-point round trip through a GeoTIFF's rational pixel scale.
pub fn same_grid(left: &Grid, right: &Grid) -> bool {
    let close = |a: f64, b: f64| (a - b).abs() <= (a.abs().max(b.abs()) * 1e-9).max(1e-9);
    left.epsg == right.epsg
        && left.width == right.width
        && left.height == right.height
        && close(left.origin_x, right.origin_x)
        && close(left.origin_y, right.origin_y)
        && close(left.scale_x, right.scale_x)
        && close(left.scale_y, right.scale_y)
}

/// Resample every band of `source` onto `target`.
///
/// The output has `target`'s shape and `source`'s band names, and is
/// georeferenced from `target` — with `source`'s NoData, since the target grid
/// says nothing about what a missing sample looks like in this raster. Two grids
/// that already agree on CRS are sampled directly, without the round trip
/// through WGS84, so an identity resample reproduces the source exactly.
///
/// A source with no georeferencing, a non-positive pixel scale on either grid,
/// or a CRS pair `geo_conv` cannot convert is an `Err` naming what is wrong: the
/// caller gets a sentence instead of a raster nobody can place.
pub fn resample(source: &Raster, target: &Grid, knob: Knob) -> Result<Raster, String> {
    let source_reference = source.georef.as_ref().ok_or_else(|| {
        "the source raster carries no georeferencing, so its pixels cannot be placed; refusing to assume the AOI".to_string()
    })?;
    require_north_up(target.epsg, target.scale_x, target.scale_y, "target")?;
    require_north_up(
        source_reference.epsg,
        source_reference.scale_x,
        source_reference.scale_y,
        "source",
    )?;
    let pixels = target.width as u64 * target.height as u64;
    if pixels > crate::raster::MAX_PIXELS as u64 {
        return Err(format!(
            "the target grid is {}x{} pixels, past the {} this engine decodes; resample onto a smaller area",
            target.width,
            target.height,
            crate::raster::MAX_PIXELS
        ));
    }
    if source_reference.epsg != target.epsg {
        require_convertible(source_reference.epsg, target.epsg)?;
    }

    let output_reference = grid_georef(target, source_reference.nodata);
    // One buffer per source band, pre-filled with the value a hole takes, so a
    // band is written once and never reallocated.
    let mut bands: Vec<Vec<f64>> = (0..source.bands.len())
        .map(|_| vec![f64::NAN; pixels as usize])
        .collect();
    // The projection is computed a row at a time and shared by every band: a
    // four-band stack must not pay for the transform four times.
    let mut row_pixels: Vec<(f64, f64)> = Vec::with_capacity(target.width as usize);
    for row in 0..target.height {
        row_pixels.clear();
        for col in 0..target.width {
            row_pixels.push(source_pixel(source_reference, &output_reference, col, row)?);
        }
        let start = row as usize * target.width as usize;
        for (band, values) in bands.iter_mut().enumerate() {
            for (offset, &(source_col, source_row)) in row_pixels.iter().enumerate() {
                let Some(slot) = values.get_mut(start + offset) else {
                    continue;
                };
                *slot = sample(source, band, source_col, source_row, knob);
            }
        }
    }

    Ok(Raster {
        width: target.width,
        height: target.height,
        bands,
        band_names: source.band_names.clone(),
        georef: Some(output_reference),
    })
}

/// Mosaic several rasters of the same kind onto one grid: the first finite
/// source value at a target pixel wins, so tiles that overlap do not average
/// into a seam.
///
/// Each source is resampled onto `target` first, which is where the CRS and
/// NoData rules live; combining is then a scan for the first finite value. All
/// sources must carry the same number of bands — a mosaic of a one-band mask and
/// a two-band product has no band layout to name, so it is refused.
///
/// The output carries the first source's NoData. A fill value that happens to
/// equal that sentinel would therefore read as missing downstream; that is the
/// one thing a single NoData field cannot express, and it is rare enough that
/// refusing the whole mosaic for it would be worse.
pub fn mosaic(sources: &[Raster], target: &Grid, knob: Knob) -> Result<Raster, String> {
    let (first, rest) = sources
        .split_first()
        .ok_or_else(|| "a mosaic needs at least one source raster".to_string())?;
    for (index, source) in rest.iter().enumerate() {
        if source.bands.len() != first.bands.len() {
            return Err(format!(
                "a mosaic needs one band layout: source 0 has {} band(s) [{}] and source {} has {} [{}]",
                first.bands.len(),
                first.band_names.join(", "),
                index + 1,
                source.bands.len(),
                source.band_names.join(", ")
            ));
        }
    }

    let mut combined = resample(first, target, knob)?;
    for source in rest {
        let tile = resample(source, target, knob)?;
        for (band, tile_band) in combined.bands.iter_mut().zip(tile.bands.iter()) {
            for (slot, value) in band.iter_mut().zip(tile_band.iter()) {
                // Holes are NaN by the time a tile leaves `resample`, whichever
                // sentinel the source used, so NaN is the only test needed here.
                if slot.is_nan() && value.is_finite() {
                    *slot = *value;
                }
            }
        }
    }
    Ok(combined)
}

/// The georeferencing a raster on this grid carries. NoData is the caller's to
/// supply: it describes the values, not the grid.
fn grid_georef(grid: &Grid, nodata: Option<f64>) -> GeoRef {
    GeoRef {
        epsg: grid.epsg,
        origin_x: grid.origin_x,
        origin_y: grid.origin_y,
        scale_x: grid.scale_x,
        scale_y: grid.scale_y,
        nodata,
    }
}

/// Refuse a grid the sampling cannot express. A negative scale is a south-up
/// raster and a zero scale has no pixels at all; `!(scale > 0.0)` also catches a
/// NaN scale, which would otherwise pass a plain `<= 0.0` test. A rotated
/// georeferencing cannot even be written into a `GeoRef`, whose only geometry is
/// two scales, and everything the engine reads is north-up.
fn require_north_up(epsg: u32, scale_x: f64, scale_y: f64, what: &str) -> Result<(), String> {
    if scale_x > 0.0 && scale_y > 0.0 {
        return Ok(());
    }
    Err(format!(
        "the {what} grid (EPSG:{epsg}) has a pixel scale of ({scale_x}, {scale_y}); \
         the engine samples north-up grids and cannot express a rotation"
    ))
}

/// Refuse a CRS pair by naming both codes, rather than letting `geo_conv`
/// answer for one end of the chain and leave the other unexplained.
fn require_convertible(source_epsg: u32, target_epsg: u32) -> Result<(), String> {
    if crate::geo_conv::supported(source_epsg) && crate::geo_conv::supported(target_epsg) {
        return Ok(());
    }
    Err(format!(
        "cannot resample EPSG:{source_epsg} onto EPSG:{target_epsg}: the engine converts \
         EPSG:4326, EPSG:3857, EPSG:6933 and UTM zones (326xx/327xx) only"
    ))
}

/// The source fractional pixel under a target pixel centre. Same CRS on both
/// ends skips the WGS84 detour: a round trip through lon/lat is not bit-exact,
/// and an identity resample has no reason to pay for it.
fn source_pixel(
    source: &GeoRef,
    target: &GeoRef,
    col: u32,
    row: u32,
) -> Result<(f64, f64), String> {
    let (x, y) = target.pixel_center(col as f64, row as f64);
    if source.epsg == target.epsg {
        return Ok(source.to_pixel(x, y));
    }
    let (lon, lat) = crate::geo_conv::to_lonlat(target.epsg, x, y)?;
    let (source_x, source_y) = crate::geo_conv::from_lonlat(source.epsg, lon, lat)?;
    Ok(source.to_pixel(source_x, source_y))
}

/// One band's value at a fractional source pixel, by the knob's rule; NaN when
/// the point is off the grid or the neighbourhood bilinear needs is incomplete.
fn sample(source: &Raster, band: usize, col: f64, row: f64, knob: Knob) -> f64 {
    if !inside(col, row, source.width, source.height) {
        return f64::NAN;
    }
    match knob {
        Knob::Nearest => nearest(source, band, col, row),
        Knob::Bilinear => bilinear(source, band, col, row),
    }
}

/// Inside the grid including its half-pixel border, which is where the outer
/// centres' support reaches. A non-finite coordinate compares false and so reads
/// as outside: a projection that answered NaN has said nothing about a pixel.
fn inside(col: f64, row: f64, width: u32, height: u32) -> bool {
    col >= -0.5 && col <= width as f64 - 0.5 && row >= -0.5 && row <= height as f64 - 0.5
}

/// Round to the nearest centre and copy, so a class stays one of the classes the
/// source had. The clamp holds the tie at the grid's half-pixel border on the
/// last centre instead of rounding off the grid.
fn nearest(source: &Raster, band: usize, col: f64, row: f64) -> f64 {
    let max_col = source.width.saturating_sub(1) as f64;
    let max_row = source.height.saturating_sub(1) as f64;
    let col = col.round().clamp(0.0, max_col) as i64;
    let row = row.round().clamp(0.0, max_row) as i64;
    source.sample(band, col, row).unwrap_or(f64::NAN)
}

/// The four surrounding centres, weighted by distance.
///
/// The coordinate is clamped to `[0, size - 1]` first: outside the outermost
/// centres there is no second sample to weigh, so the nearest centre stands in
/// rather than the pixel turning into a NaN at the border of a grid it is
/// actually inside. All four corners must be present — a zero weight does not
/// excuse a missing one — because a partial neighbourhood has no answer that
/// did not come from somewhere else.
fn bilinear(source: &Raster, band: usize, col: f64, row: f64) -> f64 {
    let max_col = source.width.saturating_sub(1) as f64;
    let max_row = source.height.saturating_sub(1) as f64;
    let col = col.clamp(0.0, max_col);
    let row = row.clamp(0.0, max_row);
    let col0 = col.floor();
    let row0 = row.floor();
    let fx = col - col0;
    let fy = row - row0;
    let col0 = col0 as i64;
    let row0 = row0 as i64;
    // After the clamp col0 is in `0..=max_col`, so both corners are on the grid
    // and the far one collapses onto the near one at the border.
    let col1 = (col0 + 1).min(max_col as i64);
    let row1 = (row0 + 1).min(max_row as i64);
    let (Some(near_left), Some(near_right), Some(far_left), Some(far_right)) = (
        source.sample(band, col0, row0),
        source.sample(band, col1, row0),
        source.sample(band, col0, row1),
        source.sample(band, col1, row1),
    ) else {
        return f64::NAN;
    };
    near_left * (1.0 - fx) * (1.0 - fy)
        + near_right * fx * (1.0 - fy)
        + far_left * (1.0 - fx) * fy
        + far_right * fx * fy
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A north-up georeferencing with one pixel size for both axes.
    fn north_up(
        epsg: u32,
        origin_x: f64,
        origin_y: f64,
        scale: f64,
        nodata: Option<f64>,
    ) -> GeoRef {
        GeoRef {
            epsg,
            origin_x,
            origin_y,
            scale_x: scale,
            scale_y: scale,
            nodata,
        }
    }

    /// A synthetic raster with numbered bands, so a test that does not care
    /// about band names does not have to write them.
    fn raster(width: u32, height: u32, bands: Vec<Vec<f64>>, georef: Option<GeoRef>) -> Raster {
        let band_names = (1..=bands.len())
            .map(|index| format!("band{index}"))
            .collect();
        Raster {
            width,
            height,
            bands,
            band_names,
            georef,
        }
    }

    #[test]
    fn same_grid_tolerates_the_tiff_round_trip() {
        let mut left = Grid {
            epsg: 4326,
            origin_x: 29.0,
            origin_y: -19.0,
            scale_x: 0.0001,
            scale_y: 0.0001,
            width: 10,
            height: 10,
        };
        let right = left.clone();
        assert!(same_grid(&left, &right));
        left.origin_x += 1e-12;
        assert!(same_grid(&left, &right));
        left.width = 11;
        assert!(!same_grid(&left, &right));
    }

    #[test]
    fn same_crs_identity_reproduces_every_sample_and_keeps_the_georef() {
        let reference = north_up(32735, 543_210.0, 7_865_430.0, 10.0, Some(f64::NAN));
        let source = Raster {
            width: 4,
            height: 3,
            bands: vec![
                vec![
                    1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0, 12.0,
                ],
                vec![
                    1401.0, 1402.0, 1403.0, 1404.0, 1405.0, 1406.0, 1407.0, 1408.0, 1409.0, 1410.0,
                    1411.0, 1412.0,
                ],
            ],
            band_names: vec!["class".to_string(), "elevation".to_string()],
            georef: Some(reference.clone()),
        };
        let target = Grid::from_raster(&source).expect("a georeferenced raster has a grid");

        let out = resample(&source, &target, Knob::Nearest).expect("identity resample");
        assert_eq!((out.width, out.height), (4, 3));
        assert_eq!(out.bands, source.bands, "every band, sample for sample");
        assert_eq!(out.band_names, source.band_names);
        // Field by field: this engine writes a NoData of NaN and NaN is not
        // equal to itself, so the derived PartialEq on GeoRef cannot be used.
        let carried = out.georef.as_ref().expect("georef");
        assert_eq!(carried.epsg, reference.epsg);
        assert_eq!(carried.origin_x, reference.origin_x);
        assert_eq!(carried.origin_y, reference.origin_y);
        assert_eq!(carried.scale_x, reference.scale_x);
        assert_eq!(carried.scale_y, reference.scale_y);
        assert_eq!(
            carried.nodata.map(f64::to_bits),
            reference.nodata.map(f64::to_bits),
            "NoData travels with the raster, not the grid"
        );

        let smooth = resample(&source, &target, Knob::Bilinear).expect("identity bilinear");
        assert_eq!(smooth.bands.len(), 2);
        for (band, source_band) in smooth.bands.iter().zip(source.bands.iter()) {
            for (value, expected) in band.iter().zip(source_band.iter()) {
                assert!(
                    (value - expected).abs() < 1e-9,
                    "bilinear identity drifted: {value} vs {expected}"
                );
            }
        }
    }

    #[test]
    fn nearest_upsample_copies_classes_without_blending() {
        // Two 20 m class pixels per axis become four 10 m ones.
        let source = Raster {
            width: 2,
            height: 2,
            bands: vec![vec![1.0, 2.0, 3.0, 4.0]],
            band_names: vec!["class".to_string()],
            georef: Some(north_up(32735, 500_000.0, 7_800_000.0, 20.0, None)),
        };
        let target = Grid {
            epsg: 32735,
            origin_x: 500_000.0,
            origin_y: 7_800_000.0,
            scale_x: 10.0,
            scale_y: 10.0,
            width: 4,
            height: 4,
        };
        let out = resample(&source, &target, Knob::Nearest).expect("upsample");
        assert_eq!(
            out.bands[0],
            vec![1.0, 1.0, 2.0, 2.0, 1.0, 1.0, 2.0, 2.0, 3.0, 3.0, 4.0, 4.0, 3.0, 3.0, 4.0, 4.0],
            "each 10 m pixel copies the class it sits in"
        );
        assert!(!out.bands[0].contains(&3.5), "no class was averaged");
        let mut classes: Vec<f64> = out.bands[0].clone();
        classes.sort_by(f64::total_cmp);
        classes.dedup();
        assert_eq!(classes, vec![1.0, 2.0, 3.0, 4.0]);
    }

    #[test]
    fn bilinear_matches_the_analytic_value_on_a_linear_ramp() {
        // v(col, row) = 10 * col - 4 * row + 7 over an 8x8 grid at 10 m.
        let values: Vec<f64> = (0..64)
            .map(|index| {
                let (col, row) = ((index % 8) as f64, (index / 8) as f64);
                10.0 * col - 4.0 * row + 7.0
            })
            .collect();
        let source = raster(
            8,
            8,
            vec![values],
            Some(north_up(32735, 600_000.0, 7_800_000.0, 10.0, None)),
        );
        // Shifted 3 m east and 7 m south, so target pixel (2, 2) lands on source
        // fractional pixel (2.3, 2.7) — not a centre, and not a tie.
        let target = Grid {
            epsg: 32735,
            origin_x: 600_003.0,
            origin_y: 7_799_993.0,
            scale_x: 10.0,
            scale_y: 10.0,
            width: 6,
            height: 6,
        };
        let out = resample(&source, &target, Knob::Bilinear).expect("ramp");
        let expected = 10.0 * 2.3 - 4.0 * 2.7 + 7.0;
        let value = out.bands[0][2 * 6 + 2];
        assert!(
            (value - expected).abs() < 1e-6,
            "bilinear {value} vs analytic {expected}"
        );

        // Nearest snaps the same pixel to (2, 3): 15, thirteen per cent low.
        let snapped = resample(&source, &target, Knob::Nearest).expect("ramp nearest");
        assert_eq!(snapped.bands[0][2 * 6 + 2], 15.0);
    }

    #[test]
    fn a_pixel_outside_the_source_is_nan() {
        let values: Vec<f64> = (0..16).map(|index| index as f64).collect();
        let source = raster(
            4,
            4,
            vec![values],
            Some(north_up(32735, 600_000.0, 7_800_000.0, 10.0, None)),
        );
        // Row 0 starts 33 m west of the source, so its fractional columns run
        // -3.3, -2.3, -1.3, -0.3, 0.7, 1.7, 2.7, 3.7: the first three and the
        // last are off the grid.
        let partial = Grid {
            epsg: 32735,
            origin_x: 599_967.0,
            origin_y: 7_800_000.0,
            scale_x: 10.0,
            scale_y: 10.0,
            width: 8,
            height: 1,
        };
        let out = resample(&source, &partial, Knob::Nearest).expect("partial cover");
        let row = &out.bands[0];
        assert!(row[0].is_nan() && row[1].is_nan() && row[2].is_nan());
        assert_eq!(row[3..7].to_vec(), vec![0.0, 1.0, 2.0, 3.0]);
        assert!(
            row[7].is_nan(),
            "past the last centre by more than half a pixel"
        );

        // A grid a kilometre away covers nothing at all.
        let elsewhere = Grid {
            epsg: 32735,
            origin_x: 601_000.0,
            origin_y: 7_800_000.0,
            scale_x: 10.0,
            scale_y: 10.0,
            width: 3,
            height: 3,
        };
        let out = resample(&source, &elsewhere, Knob::Bilinear).expect("elsewhere");
        assert!(out.bands[0].iter().all(|value| value.is_nan()));
    }

    #[test]
    fn one_missing_neighbour_makes_the_bilinear_result_nan() {
        let mut values: Vec<f64> = (0..16).map(|index| index as f64).collect();
        values[15] = f64::NAN;
        let source = raster(
            4,
            4,
            vec![values],
            Some(north_up(32735, 600_000.0, 7_800_000.0, 10.0, None)),
        );
        // Half a pixel east and south: target (2, 2) sits exactly among source
        // pixels 10, 11, 14 and 15, and 15 is the hole.
        let target = Grid {
            epsg: 32735,
            origin_x: 600_005.0,
            origin_y: 7_799_995.0,
            scale_x: 10.0,
            scale_y: 10.0,
            width: 3,
            height: 3,
        };
        let out = resample(&source, &target, Knob::Bilinear).expect("hole");
        assert!(
            out.bands[0][2 * 3 + 2].is_nan(),
            "one missing corner is enough; it must not be renormalised away"
        );
        // Target (0, 0) has four finite corners 0, 1, 4, 5.
        assert!((out.bands[0][0] - 2.5).abs() < 1e-12, "{}", out.bands[0][0]);
    }

    #[test]
    fn a_nodata_sentinel_counts_as_a_missing_neighbour() {
        let mut values: Vec<f64> = (0..16).map(|index| index as f64).collect();
        values[15] = -9999.0;
        let source = raster(
            4,
            4,
            vec![values],
            Some(north_up(32735, 600_000.0, 7_800_000.0, 10.0, Some(-9999.0))),
        );
        let target = Grid {
            epsg: 32735,
            origin_x: 600_005.0,
            origin_y: 7_799_995.0,
            scale_x: 10.0,
            scale_y: 10.0,
            width: 3,
            height: 3,
        };
        let out = resample(&source, &target, Knob::Bilinear).expect("sentinel");
        assert!(out.bands[0][2 * 3 + 2].is_nan());
        let snapped = resample(&source, &target, Knob::Nearest).expect("sentinel nearest");
        assert!(
            snapped.bands[0][2 * 3 + 2].is_nan(),
            "the sentinel must never be copied as a height"
        );
    }

    #[test]
    fn bilinear_clamps_between_the_outer_centres_and_the_edge() {
        // v(col, row) = 10 * col + row, so which axis was clamped is readable.
        let values: Vec<f64> = (0..16)
            .map(|index| (10 * (index % 4) + index / 4) as f64)
            .collect();
        let source = raster(
            4,
            4,
            vec![values],
            Some(north_up(32735, 600_000.0, 7_800_000.0, 10.0, None)),
        );
        // 3 m west and 2 m north of the grid: fractional columns start at -0.3
        // and rows at -0.2, both within the half-pixel border.
        let target = Grid {
            epsg: 32735,
            origin_x: 599_997.0,
            origin_y: 7_800_002.0,
            scale_x: 10.0,
            scale_y: 10.0,
            width: 2,
            height: 2,
        };
        let out = resample(&source, &target, Knob::Bilinear).expect("edge clamp");
        assert!((out.bands[0][0] - 0.0).abs() < 1e-12, "{}", out.bands[0][0]);
        assert!(
            (out.bands[0][1] - 7.0).abs() < 1e-12,
            "column clamped to 0, row between 0 and 1: {}",
            out.bands[0][1]
        );
        assert!(
            (out.bands[0][2] - 0.8).abs() < 1e-12,
            "row clamped to 0, column between 0 and 1: {}",
            out.bands[0][2]
        );
    }

    #[test]
    fn a_wgs84_source_lands_where_the_projection_says_it_does() {
        // A 20x20 land-cover mask at 0.001 deg over Harare, each pixel carrying
        // its own index so a misplaced sample shows up in the number.
        let reference = GeoRef {
            epsg: 4326,
            origin_x: 29.70,
            origin_y: -19.00,
            scale_x: 0.001,
            scale_y: 0.001,
            nodata: None,
        };
        let values: Vec<f64> = (0..400)
            .map(|index| (index % 20 + 10 * (index / 20)) as f64)
            .collect();
        let source = Raster {
            width: 20,
            height: 20,
            bands: vec![values],
            band_names: vec!["class".to_string()],
            georef: Some(reference.clone()),
        };
        // 12x12 target pixels at 30 m, centred on the mask, in UTM 35S.
        let (centre_x, centre_y) =
            crate::geo_conv::from_lonlat(32735, 29.71, -19.01).expect("utm 35S");
        let target = Grid {
            epsg: 32735,
            origin_x: centre_x - 180.0,
            origin_y: centre_y + 180.0,
            scale_x: 30.0,
            scale_y: 30.0,
            width: 12,
            height: 12,
        };
        let out = resample(&source, &target, Knob::Nearest).expect("4326 -> 32735");

        // The expectation comes from the same helpers the resample uses, so the
        // test checks the wiring, not a number copied out of a run.
        let target_reference = grid_georef(&target, None);
        let mut checked = 0;
        for row in 0..12u32 {
            for col in 0..12u32 {
                let (x, y) = target_reference.pixel_center(col as f64, row as f64);
                let (lon, lat) = crate::geo_conv::to_lonlat(32735, x, y).expect("utm -> lonlat");
                let (source_col, source_row) = reference.to_pixel(lon, lat);
                let value = out.bands[0][row as usize * 12 + col as usize];
                let inside =
                    (-0.5..=19.5).contains(&source_col) && (-0.5..=19.5).contains(&source_row);
                if !inside {
                    assert!(
                        value.is_nan(),
                        "off the mask must be NaN at target ({col}, {row}), got {value}"
                    );
                    continue;
                }
                let source_col = (source_col.round() as i64).clamp(0, 19);
                let source_row = (source_row.round() as i64).clamp(0, 19);
                let expected = (source_col + 10 * source_row) as f64;
                assert_eq!(value, expected, "at target pixel ({col}, {row})");
                checked += 1;
            }
        }
        assert_eq!(checked, 144, "the target window sits inside the mask");
        let output_reference = out.georef.as_ref().expect("georef");
        assert_eq!(output_reference.epsg, 32735);
        assert_eq!(output_reference.origin_x, target.origin_x);
        assert_eq!(output_reference.scale_y, 30.0);
    }

    #[test]
    fn an_unsupported_crs_pair_is_refused_by_epsg() {
        let source = raster(
            2,
            2,
            vec![vec![1.0, 2.0, 3.0, 4.0]],
            Some(north_up(3395, 0.0, 0.0, 30.0, None)),
        );
        let target = Grid {
            epsg: 32735,
            origin_x: 600_000.0,
            origin_y: 7_800_000.0,
            scale_x: 30.0,
            scale_y: 30.0,
            width: 2,
            height: 2,
        };
        let error = resample(&source, &target, Knob::Nearest).expect_err("3395 has no closed form");
        assert!(error.contains("EPSG:3395"), "{error}");
        assert!(error.contains("EPSG:32735"), "{error}");

        // The reverse direction names both codes just as clearly.
        let known = raster(
            2,
            2,
            vec![vec![1.0, 2.0, 3.0, 4.0]],
            Some(north_up(32735, 600_000.0, 7_800_000.0, 30.0, None)),
        );
        let unknown = Grid {
            epsg: 3395,
            ..target
        };
        let error = resample(&known, &unknown, Knob::Bilinear).expect_err("3395 refused");
        assert!(error.contains("EPSG:3395"), "{error}");
        assert!(error.contains("EPSG:32735"), "{error}");
    }

    #[test]
    fn a_source_without_georeferencing_is_refused() {
        let source = raster(2, 2, vec![vec![1.0, 2.0, 3.0, 4.0]], None);
        let target = Grid {
            epsg: 32735,
            origin_x: 600_000.0,
            origin_y: 7_800_000.0,
            scale_x: 30.0,
            scale_y: 30.0,
            width: 2,
            height: 2,
        };
        let error = resample(&source, &target, Knob::Nearest).expect_err("no georeferencing");
        assert!(error.contains("georeferencing"), "{error}");
    }

    #[test]
    fn a_non_positive_pixel_scale_is_refused() {
        let source = raster(
            2,
            2,
            vec![vec![1.0, 2.0, 3.0, 4.0]],
            Some(north_up(32735, 600_000.0, 7_800_000.0, 10.0, None)),
        );
        let south_up = Grid {
            epsg: 32735,
            origin_x: 600_000.0,
            origin_y: 7_800_000.0,
            scale_x: 10.0,
            scale_y: -10.0,
            width: 2,
            height: 2,
        };
        let error = resample(&source, &south_up, Knob::Nearest).expect_err("south-up");
        assert!(error.contains("north-up"), "{error}");
        assert!(error.contains("target"), "{error}");

        let zero = Grid {
            scale_x: 0.0,
            ..south_up.clone()
        };
        assert!(resample(&source, &zero, Knob::Nearest).is_err());

        let flipped = raster(
            2,
            2,
            vec![vec![1.0, 2.0, 3.0, 4.0]],
            Some(GeoRef {
                scale_x: -10.0,
                ..north_up(32735, 600_000.0, 7_800_000.0, 10.0, None)
            }),
        );
        // A target that is itself sound, so the refusal is the source's.
        let sound = Grid {
            scale_y: 10.0,
            ..south_up
        };
        let error = resample(&flipped, &sound, Knob::Nearest).expect_err("flipped x");
        assert!(error.contains("source"), "{error}");
    }

    #[test]
    fn a_target_larger_than_the_engine_decodes_is_refused() {
        let source = raster(
            2,
            2,
            vec![vec![1.0, 2.0, 3.0, 4.0]],
            Some(north_up(32735, 600_000.0, 7_800_000.0, 10.0, None)),
        );
        let huge = Grid {
            epsg: 32735,
            origin_x: 600_000.0,
            origin_y: 7_800_000.0,
            scale_x: 10.0,
            scale_y: 10.0,
            width: 40_000,
            height: 40_000,
        };
        let error = resample(&source, &huge, Knob::Nearest).expect_err("1.6e9 pixels");
        assert!(error.contains("40000x40000"), "{error}");
    }

    #[test]
    fn mosaic_keeps_the_first_source_in_the_overlap_and_fills_the_rest() {
        // Tile A covers x 0..40, tile B x 30..70: target column 3 is the seam,
        // and A has its own hole there at row 1.
        let mut first_values = vec![1.0; 16];
        // Tile A's own hole: row 1, column 3 of a four-wide tile.
        let hole = 4 + 3;
        first_values[hole] = f64::NAN;
        let first = raster(
            4,
            4,
            vec![first_values],
            Some(north_up(32735, 600_000.0, 7_800_000.0, 10.0, None)),
        );
        let second = raster(
            4,
            4,
            vec![vec![2.0; 16]],
            Some(north_up(32735, 600_030.0, 7_800_000.0, 10.0, None)),
        );
        let target = Grid {
            epsg: 32735,
            origin_x: 600_000.0,
            origin_y: 7_800_000.0,
            scale_x: 10.0,
            scale_y: 10.0,
            width: 7,
            height: 4,
        };
        let out = mosaic(&[first, second], &target, Knob::Nearest).expect("mosaic");
        // Row-major lookup into the seven-column result.
        let at = |col: usize, row: usize| row * 7 + col;
        assert_eq!((out.width, out.height), (7, 4));
        assert_eq!(
            out.bands[0][0..4].to_vec(),
            vec![1.0, 1.0, 1.0, 1.0],
            "the first tile wins the overlap"
        );
        assert_eq!(
            out.bands[0][4..7].to_vec(),
            vec![2.0, 2.0, 2.0],
            "the second tile fills where the first had nothing"
        );
        assert_eq!(
            out.bands[0][at(3, 1)],
            2.0,
            "the first tile's own hole is a hole, not a value"
        );
        assert_eq!(out.bands[0][at(2, 1)], 1.0);
        assert_eq!(out.georef.as_ref().expect("georef").epsg, 32735);
        assert_eq!(out.band_names, vec!["band1".to_string()]);
    }

    #[test]
    fn mosaic_refuses_mismatched_band_counts() {
        let single = raster(
            2,
            2,
            vec![vec![1.0; 4]],
            Some(north_up(32735, 600_000.0, 7_800_000.0, 10.0, None)),
        );
        let pair = raster(
            2,
            2,
            vec![vec![1.0; 4], vec![2.0; 4]],
            Some(north_up(32735, 600_020.0, 7_800_000.0, 10.0, None)),
        );
        let target = Grid {
            epsg: 32735,
            origin_x: 600_000.0,
            origin_y: 7_800_000.0,
            scale_x: 10.0,
            scale_y: 10.0,
            width: 4,
            height: 2,
        };
        let error =
            mosaic(&[single, pair], &target, Knob::Nearest).expect_err("band counts differ");
        assert!(error.contains("band"), "{error}");
        assert!(error.contains("source 1"), "{error}");
    }

    #[test]
    fn a_mosaic_needs_at_least_one_source() {
        let target = Grid {
            epsg: 32735,
            origin_x: 600_000.0,
            origin_y: 7_800_000.0,
            scale_x: 10.0,
            scale_y: 10.0,
            width: 2,
            height: 2,
        };
        let error = mosaic(&[], &target, Knob::Nearest).expect_err("nothing to combine");
        assert!(error.contains("at least one"), "{error}");
    }
}

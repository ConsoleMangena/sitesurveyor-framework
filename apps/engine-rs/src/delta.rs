//! The difference between two rasters: change, stated as a surface.
//!
//! The map's swipe compare shows two layers one over the other; this answers
//! the question it invites — what moved, and by how much. Two dates of the same
//! index over the same AOI differ only where the ground did, so the difference
//! is the change, and every pixel either of them did not measure stays NaN
//! rather than becoming a zero.
//!
//! The two layers rarely arrive on one grid: one date is a fetch at 10 m, the
//! other a resample an operator already made, a third a clip of the first. So
//! `b` is placed on `a`'s grid before any subtraction — bilinear, because both
//! sides of a difference are continuous surfaces, and nearest placement of a
//! continuous surface is a staircase pretending to be a measurement. The
//! subtraction therefore happens between two samples that describe the same
//! patch of ground, or it does not happen at all.

use crate::align::{self, Grid, Knob};
use crate::raster::Raster;

/// `a − b` per pixel, with `b` resampled onto `a`'s grid when the two arrived
/// on different ones.
///
/// The result carries `a`'s shape and georeferencing and one band named
/// `difference`. A pixel is NaN when either side is missing there — off the
/// grid, non-finite, or the file's NoData — and never 0: "no change measured"
/// and "no measurement" are different claims, and a zero here would put a
/// measured-looking number on ground neither date saw.
///
/// Alignment is decided from the georeferencing when both rasters carry it.
/// When either does not, no transform exists that could place `b`'s pixels on
/// `a`'s grid, so identical dimensions are the only check available and
/// different ones are an `Err` naming both shapes. That is a weaker claim than
/// an identical grid — two rasters of one size can still cover different ground
/// — and it is the most this can honestly check.
///
/// Only the first band of each raster is compared: a difference is one number
/// per pixel, and the layers a swipe compares are each drawn from one band.
pub fn difference(a: &Raster, b: &Raster) -> Result<Raster, String> {
    require_band(a, "a")?;
    require_band(b, "b")?;

    // `None` means `b` already sits on `a`'s grid; `Some` holds the resample,
    // which has to outlive the borrow taken below.
    let placed = if a.georef.is_some() && b.georef.is_some() {
        let grid = Grid::from_raster(a)?;
        if align::same_grid(&grid, &Grid::from_raster(b)?) {
            None
        } else {
            Some(align::resample(b, &grid, Knob::Bilinear)?)
        }
    } else if a.width == b.width && a.height == b.height {
        None
    } else {
        return Err(format!(
            "a is {}×{} and b is {}×{}, and at least one of them carries no georeferencing to place the other's pixels with; only identical dimensions can be compared without it",
            a.width, a.height, b.width, b.height
        ));
    };
    let b = placed.as_ref().unwrap_or(b);

    let width = a.width as usize;
    let height = a.height as usize;
    let mut values = Vec::with_capacity(width * height);
    for row in 0..height {
        for col in 0..width {
            // `sample` is the one place that decides what missing means, and it
            // answers `None` for a hole on either side — which is exactly the
            // case that must stay NaN.
            let value = match (
                a.sample(0, col as i64, row as i64),
                b.sample(0, col as i64, row as i64),
            ) {
                (Some(left), Some(right)) => left - right,
                _ => f64::NAN,
            };
            values.push(value);
        }
    }

    Ok(Raster {
        width: a.width,
        height: a.height,
        bands: vec![values],
        band_names: vec!["difference".to_string()],
        georef: a.georef.clone(),
    })
}

/// A raster whose first band does not fill its grid cannot be compared: every
/// pixel past the samples would read as missing, and the difference would report
/// a hole where the file is simply short.
fn require_band(raster: &Raster, role: &str) -> Result<(), String> {
    let band = raster
        .band(0)
        .ok_or_else(|| format!("{role} has no bands, so there is no surface to difference"))?;
    if band.len() as u64 != raster.width as u64 * raster.height as u64 {
        return Err(format!(
            "{role}'s first band holds {} samples for a {}×{} grid",
            band.len(),
            raster.width,
            raster.height
        ));
    }
    Ok(())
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

    fn raster(width: u32, height: u32, values: Vec<f64>, reference: Option<GeoRef>) -> Raster {
        Raster {
            width,
            height,
            bands: vec![values],
            band_names: vec!["band".to_string()],
            georef: reference,
        }
    }

    #[test]
    fn constant_offsets_subtract_per_pixel() {
        let reference = georef(32735, 30.0);
        let a = raster(3, 2, vec![10.0; 6], Some(reference.clone()));
        let b = raster(3, 2, vec![4.0; 6], Some(reference.clone()));

        let out = difference(&a, &b).expect("same grid, nothing to resample");

        assert_eq!((out.width, out.height), (3, 2));
        assert_eq!(out.band_names, vec!["difference".to_string()]);
        assert_eq!(out.georef, Some(reference));
        for value in out.band(0).expect("one band") {
            assert!((value - 6.0).abs() < 1e-12, "expected 6, got {value}");
        }
    }

    #[test]
    fn a_hole_on_either_side_stays_nan() {
        // No georeferencing on either side: identical shapes are all this pair
        // has, and the subtraction is still defined. One hole per side, at
        // different places, so neither mask can account for both.
        const A_HOLE: usize = 5; // row 1, col 1 of a 4-wide grid
        const B_HOLE: usize = 10; // row 2, col 2
        let mut left = vec![1.0; 16];
        let mut right = vec![0.5; 16];
        left[A_HOLE] = f64::NAN;
        right[B_HOLE] = f64::NAN;
        let a = raster(4, 4, left, None);
        let b = raster(4, 4, right, None);

        let out = difference(&a, &b).expect("identical shapes, no georeferencing needed");

        let values = out.band(0).expect("one band");
        assert!(values[A_HOLE].is_nan(), "a's hole must stay a hole");
        assert!(values[B_HOLE].is_nan(), "b's hole must stay a hole");
        for (index, value) in values.iter().enumerate() {
            if index == A_HOLE || index == B_HOLE {
                continue;
            }
            assert!(
                (value - 0.5).abs() < 1e-12,
                "pixel {index} expected 0.5, got {value}"
            );
        }
        assert!(out.georef.is_none(), "a's missing georef stays missing");
    }

    #[test]
    fn a_finer_b_lands_on_a_grid() {
        // `a` at 30 m, `b` at 15 m, both from the same corner: an `a` pixel
        // centre falls exactly between two `b` centres on each axis, so
        // bilinear reads the mean of them. `b` varies by column only, so that
        // mean is 2·col + 0.5, and `a` is built to make the difference 5
        // everywhere — which is only true if the placement is right.
        let coarse = georef(32735, 30.0);
        let mut fine = georef(32735, 15.0);
        fine.nodata = None;
        let a_values: Vec<f64> = (0..4)
            .flat_map(|_| (0..4).map(|col| 5.0 + 2.0 * col as f64 + 0.5))
            .collect();
        let b_values: Vec<f64> = (0..8).flat_map(|_| (0..8).map(|col| col as f64)).collect();
        let a = raster(4, 4, a_values, Some(coarse.clone()));
        let b = raster(8, 8, b_values, Some(fine));

        let out = difference(&a, &b).expect("b is resampled onto a's grid");

        assert_eq!((out.width, out.height), (4, 4), "the output is a's shape");
        assert_eq!(out.georef, Some(coarse), "the output is a's grid");
        assert_eq!(out.band_names, vec!["difference".to_string()]);
        for (index, value) in out.band(0).expect("one band").iter().enumerate() {
            assert!(
                (value - 5.0).abs() < 1e-9,
                "pixel {index} expected 5, got {value}"
            );
        }
    }

    #[test]
    fn mismatched_shapes_without_georeferencing_are_an_error() {
        let a = raster(2, 3, vec![1.0; 6], None);
        let b = raster(3, 2, vec![1.0; 6], None);

        let error = difference(&a, &b).expect_err("no grid to place either on");

        assert!(error.contains("2×3"), "the error names a's shape: {error}");
        assert!(error.contains("3×2"), "the error names b's shape: {error}");
    }
}

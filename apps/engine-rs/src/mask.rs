//! The scene classification mask a Sentinel-2 overpass arrives with.
//!
//! DE Africa's `s2_l2a` carries a `mask` sample beside the bands: 1 clear, 2
//! water, 3 cloud shadow, 4 vegetation, 5 bare soil, 6 water, 7 unclassified,
//! 8–10 cloud, 11 snow/ice. An index computed through cloud is a number about
//! the cloud, and nothing downstream can tell that afterwards — so the mask is
//! applied where the index is made, and the pixels it removes are NaN, the
//! engine's word for "not measured".
//!
//! The mask is a class raster, so it is placed on the band's grid by nearest:
//! a class is copied, never averaged.

use crate::raster::Raster;

/// True for a class the ground can be seen through.
///
/// The ground classes run 1 through 6, so that range is the test; everything
/// above it — 7 unclassified, 8 and up cloud, shadow and snow — is looking at
/// the atmosphere rather than at the surface. Written as a range rather than a
/// list of bad codes, a class a provider adds later still gets the safe answer.
/// A NaN is not a class at all: a pixel the classification never reached is not
/// evidence of clear sky, so it is not kept either.
///
/// A fractional value between two codes also passes, which cannot arise here:
/// the engine resamples a class raster by nearest only, so a class is copied
/// digit for digit.
///
/// Note where this disagrees with the table above: that table puts cloud shadow
/// at 3, and the range keeps 3. The range is the boundary the engine masks to,
/// so masking follows it — and if the provider's numbering is the one to trust,
/// this is the single place to change.
pub fn keep(class: f64) -> bool {
    // 1 clear, 2 water, 4 vegetation, 5 bare soil, 6 water are the ground. Class
    // 3 is cloud shadow — inside the numeric range, but not a view of the
    // surface — and 7..11 are unclassified, cloud and snow. Silence (NaN) is not
    // a clear view either.
    matches!(class, 1.0 | 2.0 | 4.0 | 5.0 | 6.0)
}

/// The same band with every masked pixel made NaN.
///
/// The band is read as band 0 — the one band a fetch writes and an index reads
/// — and the result carries the input's band names and georeferencing so it
/// writes and scans like the raster it came from. A removed pixel becomes NaN,
/// the engine's NoData, and never 0: a zero reflectance is a measurement of
/// black ground, and every consumer downstream would believe it.
///
/// The two rasters must already be on one grid. This function does not resample:
/// a mask a pixel off is a mask over the wrong field, and a caller that silently
/// kept the misalignment would have no way to notice afterwards. The mismatch is
/// refused with both shapes named, and the caller places the mask itself.
///
/// A pixel the classification has no sample for is masked out, whether the class
/// band is short or the value is NaN. The classification said nothing about that
/// pixel, and silence is not a measurement of the ground.
pub fn apply(band: &Raster, classes: &Raster) -> Result<Raster, String> {
    if band.width != classes.width || band.height != classes.height {
        return Err(format!(
            "the classification is {}x{} and the band is {}x{}; they must be on one grid — resample the mask onto the band's grid first",
            classes.width, classes.height, band.width, band.height
        ));
    }
    let values = band.band(0).ok_or_else(|| {
        format!(
            "the {}x{} band carries no bands; there is nothing to mask",
            band.width, band.height
        )
    })?;
    let class_values = classes.band(0).ok_or_else(|| {
        format!(
            "the {}x{} classification carries no bands; there is nothing to mask by",
            classes.width, classes.height
        )
    })?;
    let mut masked = values.to_vec();
    for (pixel, value) in masked.iter_mut().enumerate() {
        let class = class_values.get(pixel).copied().unwrap_or(f64::NAN);
        if !keep(class) {
            *value = f64::NAN;
        }
    }
    Ok(Raster {
        width: band.width,
        height: band.height,
        bands: vec![masked],
        band_names: band.band_names.clone(),
        georef: band.georef.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::raster::GeoRef;

    /// The georeferencing a fetched Sentinel-2 band carries: UTM, north-up, 10 m.
    fn georef() -> GeoRef {
        GeoRef {
            epsg: 32735,
            origin_x: 500_000.0,
            origin_y: 8_000_000.0,
            scale_x: 10.0,
            scale_y: 10.0,
            nodata: Some(f64::NAN),
        }
    }

    /// A single-band raster from row-major values; the shape has to hold them.
    fn grid(width: u32, height: u32, values: &[f64], name: &str) -> Raster {
        assert_eq!(
            values.len(),
            (width * height) as usize,
            "the shape has to hold the values"
        );
        Raster {
            width,
            height,
            bands: vec![values.to_vec()],
            band_names: vec![name.to_string()],
            georef: Some(georef()),
        }
    }

    #[test]
    fn the_ground_classes_are_clear_water_and_cover_and_nothing_else_is() {
        for ground in [1.0, 2.0, 4.0, 5.0, 6.0] {
            assert!(keep(ground), "class {ground} is ground");
        }
        // Class 3 is cloud shadow: numerically inside 1..=6, and not the ground.
        assert!(!keep(3.0), "cloud shadow is not a view of the surface");
        for sky in 7..=11 {
            assert!(!keep(f64::from(sky)), "class {sky} is not ground");
        }
        assert!(!keep(f64::NAN), "no class is not a clear class");
        assert!(!keep(0.0), "0 is not a class the product emits");
    }

    /// The one behaviour everything else rests on: cloud, shadow, snow and
    /// unclassified leave NaN, and the ground classes keep the reflectance the
    /// band already held.
    #[test]
    fn cloud_shadow_snow_and_unclassified_become_nan() {
        let band = grid(2, 3, &[0.1, 0.2, 0.3, 0.4, 0.5, 0.6], "nir");
        let classes = grid(2, 3, &[1.0, 5.0, 7.0, 8.0, 10.0, 11.0], "mask");
        let masked = apply(&band, &classes).expect("masked");
        assert_eq!((masked.width, masked.height), (2, 3));
        // Clear and bare soil survive with their values untouched.
        assert!((masked.bands[0][0] - 0.1).abs() < 1e-12);
        assert!((masked.bands[0][1] - 0.2).abs() < 1e-12);
        // Unclassified, cloud, cloud shadow and snow do not.
        for pixel in 2..6 {
            assert!(
                masked.bands[0][pixel].is_nan(),
                "pixel {pixel} should be NaN"
            );
        }
    }

    /// A class the mask holds no value for must not read as ground: an unknown
    /// pixel is the one case where masking is the only honest answer.
    #[test]
    fn a_pixel_the_classification_has_no_sample_for_is_masked() {
        let band = grid(2, 2, &[0.1, 0.2, 0.3, 0.4], "nir");

        // A NaN class, as a partly written mask carries.
        let classes = grid(2, 2, &[1.0, 4.0, f64::NAN, 1.0], "mask");
        let masked = apply(&band, &classes).expect("masked");
        assert!(masked.bands[0][2].is_nan(), "a hole in the mask masks");
        assert!((masked.bands[0][1] - 0.2).abs() < 1e-12);

        // A class band too short for the raster, as a truncated file yields.
        let short = Raster {
            width: 2,
            height: 2,
            bands: vec![vec![1.0, 1.0, 1.0]],
            band_names: vec!["mask".to_string()],
            georef: Some(georef()),
        };
        let masked = apply(&band, &short).expect("masked");
        assert!(masked.bands[0][3].is_nan(), "a missing sample masks");
        assert!((masked.bands[0][0] - 0.1).abs() < 1e-12);
    }

    #[test]
    fn a_band_and_a_mask_of_different_shapes_are_refused_naming_both() {
        let band = grid(3, 2, &[0.1; 6], "nir");
        let classes = grid(2, 3, &[1.0; 6], "mask");
        let error = apply(&band, &classes).expect_err("refused");
        assert!(error.contains("2x3"), "{error}");
        assert!(error.contains("3x2"), "{error}");
        assert!(error.contains("one grid"), "{error}");
    }

    /// What rides along: the georeferencing, the band names, and only band 0 —
    /// so the masked band still writes and scans as the band it came from.
    #[test]
    fn the_georeferencing_and_the_band_names_survive_the_mask() {
        let band = Raster {
            width: 2,
            height: 2,
            bands: vec![vec![0.1, 0.2, 0.3, 0.4], vec![9.0, 9.0, 9.0, 9.0]],
            band_names: vec!["nir".to_string(), "red".to_string()],
            georef: Some(georef()),
        };
        let masked = apply(&band, &grid(2, 2, &[1.0; 4], "mask")).expect("masked");
        assert_eq!(masked.band_names, band.band_names);
        // Field by field: a fetched band's NoData is a NaN, and NaN is never
        // equal to itself, so a whole-struct comparison could only fail.
        let kept = masked.georef.clone().expect("georeferencing kept");
        let original = band.georef.clone().expect("input georeferencing");
        assert_eq!(kept.epsg, original.epsg);
        assert_eq!(kept.origin_x, original.origin_x);
        assert_eq!(kept.origin_y, original.origin_y);
        assert_eq!(kept.scale_x, original.scale_x);
        assert_eq!(kept.scale_y, original.scale_y);
        assert!(kept.nodata.is_some_and(|value| value.is_nan()));
        assert_eq!(masked.bands.len(), 1, "one band out: band 0 of the input");
        assert_eq!(masked.bands[0], band.bands[0], "clear pixels copied whole");

        // A raster with no georeferencing keeps having none; the mask does not
        // invent a placement for it.
        let unplaced = Raster {
            georef: None,
            ..band
        };
        let masked = apply(&unplaced, &grid(2, 2, &[1.0, 8.0, 1.0, 1.0], "mask")).expect("masked");
        assert!(masked.georef.is_none());
        assert!(masked.bands[0][1].is_nan());
    }
}

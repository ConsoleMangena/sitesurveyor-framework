//! One pixel, every overpass the workspace holds.
//!
//! The difference between two dates answers "what moved"; a survey usually
//! wants "what has this ground been doing". Each fetch lands in its own folder
//! (`data/raw/sentinel-2/<date>/`), so the series is already on disk: sample the
//! same point in each scene and read it back in date order.
//!
//! Three rules decide what a reading is, and each is a way of not inventing a
//! number:
//!
//! - The walk is [`crate::composite::discover`]'s, unchanged: the same folders,
//!   the same skips (dot entries, a median composite, a folder without the
//!   band), the same label order. A series that read a different set of folders
//!   from the one a median would compose is a series about a workspace the rest
//!   of the engine does not see.
//! - The point is placed in each scene by that scene's own georeferencing, not
//!   by the AOI's: a fetch is a window on the acquisition, and two overpasses of
//!   one AOI need not share a grid.
//! - A reading the scene itself removed — cloud, shadow, snow, unclassified, or
//!   no class at all — comes back as no value with `masked` set, so a gap in a
//!   series says which of the two happened: nothing was measured there, or
//!   something was measured and it was not the ground.

use std::path::Path;

use serde::Serialize;

use crate::composite::discover;
use crate::geo_conv::from_lonlat;
use crate::mask::keep;
use crate::raster::{self, Raster};

/// The scene classification the fetch writes beside the bands.
const MASK_FILE: &str = "optical_mask.tif";

/// The manifest a scene folder carries when the fetch wrote one.
const MANIFEST_FILE: &str = "scene.json";

/// The two bands NDVI is made of, as the fetch names them.
const NIR_BAND: &str = "optical_nir";
const RED_BAND: &str = "optical_red";

/// One date's reading at the point.
#[derive(Debug, Clone, Serialize)]
pub struct Sample {
    /// The folder label the reading came from (a date, or a composite's name).
    pub label: String,
    /// The overpass date when the label is one, else the manifest's `date`,
    /// else the label: a series is still readable when the only thing known
    /// about a scene is what it is called.
    pub date: String,
    /// The value, or None where that scene did not measure this point.
    pub value: Option<f64>,
    /// True when the scene's own classification masked this pixel out.
    pub masked: bool,
}

/// Every overpass of `band` that measured `lon`/`lat`, oldest label first.
///
/// One entry per scene folder, whether or not it answered: a date that dropped
/// out of the list entirely would look like a date that was never fetched, and
/// the difference between "fetched and cloudy" and "not fetched" is what tells
/// an operator to fetch another overpass.
///
/// `band` is the band file's stem, as the fetch writes it (`optical_nir`), which
/// is also what [`discover`] takes. A scene contributes `value: None` in exactly
/// these cases, and `masked` stays false in all of them because the scene never
/// made a measurement to mask:
///
/// - the file will not decode, or the raster carries no georeferencing to place
///   the point with;
/// - the point is outside the scene's extent — the ordinary case, since a fetch
///   is a window and a workspace's overpasses do not all reach the same corners;
/// - the pixel is NaN or the file's NoData: a hole in the band, which is not a
///   reading of black ground and must not be reported as one.
///
/// A pixel the classification does not keep is `masked: true` with no value: the
/// reflectance exists, and the scene's own mask says the ground was not what it
/// measured.
pub fn series(raw: &Path, band: &str, lon: f64, lat: f64) -> Vec<Sample> {
    discover(raw, band, None, None)
        .into_iter()
        .map(|scene| {
            let (label, path) = (scene.label, scene.path);
            let mut sample = Sample {
                date: date_of(&path, &label),
                label,
                value: None,
                masked: false,
            };
            let Some((band, col, row)) = pixel_of(&path, lon, lat) else {
                return sample;
            };
            // Band 0 is the one band a fetch writes per file, and the one band
            // an index reads, so it is the band this series is about.
            let Some(value) = band.sample(0, col, row) else {
                return sample;
            };
            sample.masked = classification_masks(&path, &band, col, row);
            if !sample.masked {
                sample.value = Some(value);
            }
            sample
        })
        .collect()
}

/// The same series for NDVI: (NIR − Red) / (NIR + Red) per date, where both
/// bands exist and the scene classification keeps the pixel.
///
/// A folder that fetched only one of the two bands is no sample at all rather
/// than a sample with no value: it measured no NDVI, and the series is the list
/// of overpasses that could have. A folder that holds both but whose pixels
/// cannot be ratioed — either side NaN or NoData, a shape each band disagrees
/// on, or a nil denominator — is a sample with `value: None`, so the date stays
/// in the series and says it answered nothing.
///
/// The ratio is taken between two samples at one pixel index, which is one patch
/// of ground only because the fetch wrote both bands from one request. When the
/// two shapes differ they are two grids, and this module does not resample:
/// refusing the reading is better than ratioing a NIR pixel against another
/// place's red. The result is never ±inf — a nil denominator is undefined, not
/// an index of infinity — and a ratio that is not finite is no value.
pub fn ndvi_series(raw: &Path, lon: f64, lat: f64) -> Vec<Sample> {
    discover(raw, NIR_BAND, None, None)
        .into_iter()
        // Both sides of the ratio are required, and `discover` walked one: the
        // red file is the other, in the same folder, written by the same fetch.
        .filter(|scene| red_beside(&scene.path).is_some())
        .map(|scene| {
            let (label, path) = (scene.label, scene.path);
            let mut sample = Sample {
                date: date_of(&path, &label),
                label,
                value: None,
                masked: false,
            };
            let Some((nir, col, row)) = pixel_of(&path, lon, lat) else {
                return sample;
            };
            let Some(red) = red_beside(&path).and_then(|path| raster::decode(&path).ok()) else {
                return sample;
            };
            if (red.width, red.height) != (nir.width, nir.height) {
                return sample;
            }
            let (Some(nir_value), Some(red_value)) =
                (nir.sample(0, col, row), red.sample(0, col, row))
            else {
                return sample;
            };
            sample.masked = classification_masks(&path, &nir, col, row);
            if sample.masked {
                return sample;
            }
            let denominator = nir_value + red_value;
            // The index is undefined where NIR + Red is nil: there is no ratio
            // to report, and an infinity would draw as a spike in a chart of
            // reflectances that never happened.
            if denominator == 0.0 {
                return sample;
            }
            let ndvi = (nir_value - red_value) / denominator;
            if ndvi.is_finite() {
                sample.value = Some(ndvi);
            }
            sample
        })
        .collect()
}

/// The red band beside a scene's NIR file, when that folder holds one.
fn red_beside(nir_path: &Path) -> Option<std::path::PathBuf> {
    let red = nir_path.with_file_name(format!("{RED_BAND}.tif"));
    red.is_file().then_some(red)
}

/// A scene's band raster and the pixel of it that covers `lon`/`lat`.
///
/// `None` is every way a scene cannot answer for the point: a file that will not
/// decode, a raster with no georeferencing to place the point with, and a point
/// outside the grid. None of them is an error — a workspace of overpasses of one
/// AOI routinely holds a scene that does not reach every corner of it — so the
/// caller turns them into a sample with no value.
fn pixel_of(path: &Path, lon: f64, lat: f64) -> Option<(Raster, i64, i64)> {
    let raster = raster::decode(path).ok()?;
    let georef = raster.georef.as_ref()?;
    let (x, y) = from_lonlat(georef.epsg, lon, lat).ok()?;
    // `to_pixel` names pixel centres at integers, so the nearest centre is the
    // pixel that holds the point. Deliberately not interpolated: one point is
    // one pixel of one scene, and a bilinear blend of a neighbour's cloud is
    // still cloud.
    let (col, row) = georef.to_pixel(x, y);
    let (col, row) = (col.round(), row.round());
    if !(col.is_finite() && row.is_finite()) {
        return None;
    }
    if col < 0.0 || row < 0.0 || col >= f64::from(raster.width) || row >= f64::from(raster.height) {
        return None;
    }
    Some((raster, col as i64, row as i64))
}

/// The date a reading belongs to.
///
/// The label is a date for an overpass the fetch named after its acquisition,
/// and that is the date by construction. A label that is not one (a name an
/// operator chose) falls back to the manifest's own `date`, and a folder with
/// neither is dated by its label — better a name in the date column than a
/// blank that hides which reading is which.
fn date_of(band_path: &Path, label: &str) -> String {
    if is_date(label) {
        return label.to_string();
    }
    manifest_date(band_path).unwrap_or_else(|| label.to_string())
}

/// Whether a label is the `YYYY-MM-DD` the fetch writes for an overpass. Length
/// and the two separators settle it: a composite's `2023-06-05_2024-08-11` is
/// not one, and no label of another shape is mistaken for a date.
fn is_date(label: &str) -> bool {
    let bytes = label.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
}

/// The `date` a scene's manifest declares, when it declares a usable one.
///
/// A missing manifest, one that will not parse, and one whose `date` is empty
/// (the fetch writes `""` when the provider stated no acquisition time) all say
/// the same thing: this folder does not know a better date than its name.
fn manifest_date(band_path: &Path) -> Option<String> {
    let folder = band_path.parent()?;
    let text = std::fs::read_to_string(folder.join(MANIFEST_FILE)).ok()?;
    let manifest: serde_json::Value = serde_json::from_str(&text).ok()?;
    let date = manifest.get("date")?.as_str()?.trim();
    if date.is_empty() {
        None
    } else {
        Some(date.to_string())
    }
}

/// Whether the scene's own classification removed the pixel at `col`/`row`.
///
/// The mask is optional: a fetch narrowed to bands holds none, and a series with
/// no mask is a series of reflectances, which is what was asked for.
///
/// Alignment is not driven from the georeferencing here. The fetch writes the
/// mask from the same request as the bands, so a mask of this band's shape is
/// already on this band's grid; a mask of another shape belongs to another
/// window, and sampling it at this band's pixel would read a different patch of
/// ground and could put a cloud on a clear pixel. A differently shaped mask is
/// skipped, as is one that will not decode — a broken file is no mask, not a
/// scene reported entirely cloud-covered on the strength of a failed read.
fn classification_masks(band_path: &Path, band: &Raster, col: i64, row: i64) -> bool {
    let Some(folder) = band_path.parent() else {
        return false;
    };
    let mask_path = folder.join(MASK_FILE);
    if !mask_path.is_file() {
        return false;
    }
    let Ok(classes) = raster::decode(&mask_path) else {
        return false;
    };
    if classes.width != band.width || classes.height != band.height {
        return false;
    }
    // A pixel the classification holds no class for is not kept either: silence
    // about the ground is not a clear view of it, the rule [`crate::mask::apply`]
    // applies to a whole band.
    !keep(classes.sample(0, col, row).unwrap_or(f64::NAN))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geo_conv::to_lonlat;
    use crate::raster::{write_geotiff_f32, GeoRef};
    use std::path::PathBuf;

    /// The georeferencing a fetched Sentinel-2 band carries: UTM 35S, north-up,
    /// 10 m pixels.
    fn anchor() -> GeoRef {
        GeoRef {
            epsg: 32735,
            origin_x: 500_000.0,
            origin_y: 8_000_000.0,
            scale_x: 10.0,
            scale_y: 10.0,
            nodata: Some(f64::NAN),
        }
    }

    /// A scratch `data/raw` for the folder-walking tests: the walk cannot be
    /// tested without a tree, and the tree is made here rather than kept in the
    /// repo as a fixture.
    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "engine-timeseries-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("scratch raw");
        root
    }

    /// A scene folder inside the scratch workspace.
    fn scene(raw: &Path, label: &str) -> PathBuf {
        let folder = raw.join("sentinel-2").join(label);
        std::fs::create_dir_all(&folder).expect("scene folder");
        folder
    }

    /// A band file on the anchor grid, written through the engine's own writer
    /// so the tests exercise the decode path and the georeferencing tags a fetch
    /// really produces rather than a hand-built raster.
    fn band(folder: &Path, name: &str, width: u32, height: u32, values: &[f64]) {
        let values: Vec<f32> = values.iter().map(|value| *value as f32).collect();
        write_geotiff_f32(
            &folder.join(format!("{name}.tif")),
            width,
            height,
            &values,
            Some(&anchor()),
        )
        .expect("band file");
    }

    /// The WGS84 centre of a pixel on the anchor grid: the point a request names
    /// when it means that pixel.
    fn centre(col: i64, row: i64) -> (f64, f64) {
        let georef = anchor();
        let (x, y) = georef.pixel_center(col as f64, row as f64);
        to_lonlat(georef.epsg, x, y).expect("lon/lat")
    }

    #[test]
    fn two_dated_folders_answer_two_readings_oldest_first() {
        let raw = scratch("two-dates");
        // A 3x3 scene per date, with the reading only on pixel (1, 1): any other
        // pixel would answer 0 and hide a placement done one pixel off.
        band(
            &scene(&raw, "2024-08-11"),
            "optical_nir",
            3,
            3,
            &[0.0, 0.0, 0.0, 0.0, 0.34, 0.0, 0.0, 0.0, 0.0],
        );
        band(
            &scene(&raw, "2023-10-28"),
            "optical_nir",
            3,
            3,
            &[0.0, 0.0, 0.0, 0.0, 0.21, 0.0, 0.0, 0.0, 0.0],
        );
        // A folder between the two dates that fetched another band is not an
        // overpass of this one.
        scene(&raw, "2024-01-14");

        let (lon, lat) = centre(1, 1);
        let samples = series(&raw, "optical_nir", lon, lat);
        assert_eq!(samples.len(), 2, "one sample per scene of this band");
        assert_eq!(samples[0].label, "2023-10-28");
        assert_eq!(samples[0].date, "2023-10-28");
        assert!(!samples[0].masked, "no mask file, nothing masked");
        let older = samples[0].value.expect("the older reading");
        assert!((older - 0.21).abs() < 1e-6, "{older}");
        assert_eq!(samples[1].label, "2024-08-11");
        let newer = samples[1].value.expect("the newer reading");
        assert!((newer - 0.34).abs() < 1e-6, "{newer}");
        let _ = std::fs::remove_dir_all(&raw);
    }

    #[test]
    fn a_cloudy_pixel_is_masked_and_carries_no_value() {
        let raw = scratch("cloudy");
        let folder = scene(&raw, "2023-10-28");
        band(&folder, "optical_nir", 2, 2, &[0.4; 4]);
        // Class 9 is cloud: the fetch kept the reflectance, the classification
        // says the ground was not what it measured.
        band(&folder, "optical_mask", 2, 2, &[1.0, 9.0, 1.0, 1.0]);

        let (lon, lat) = centre(1, 0);
        let samples = series(&raw, "optical_nir", lon, lat);
        assert_eq!(samples.len(), 1, "the date stays in the series");
        assert!(samples[0].masked, "cloud is masked");
        assert!(samples[0].value.is_none(), "and carries no value");

        // The clear pixel beside it is a reading, so the mask removed this pixel
        // and not the scene.
        let (lon, lat) = centre(0, 0);
        let clear = series(&raw, "optical_nir", lon, lat);
        assert!(!clear[0].masked);
        let value = clear[0].value.expect("the clear reading");
        assert!((value - 0.4).abs() < 1e-6, "{value}");
        let _ = std::fs::remove_dir_all(&raw);
    }

    #[test]
    fn a_point_outside_a_scene_is_no_reading_and_so_is_one_that_will_not_decode() {
        let raw = scratch("outside");
        band(&scene(&raw, "2023-10-28"), "optical_nir", 2, 2, &[0.4; 4]);
        // A folder holding the band it was asked for and nothing readable.
        let broken = scene(&raw, "2023-11-12");
        std::fs::write(broken.join("optical_nir.tif"), b"not a tiff").expect("broken band");

        // A kilometre north of a 20 m scene: still a point on the earth, and
        // outside every overpass in the workspace.
        let (lon, lat) = centre(1, 1);
        let samples = series(&raw, "optical_nir", lon, lat + 0.01);
        assert_eq!(samples.len(), 2, "both folders are still overpasses");
        for sample in &samples {
            assert!(sample.value.is_none(), "{} is no reading", sample.label);
            assert!(
                !sample.masked,
                "{}: outside the extent is not cloud",
                sample.label
            );
        }
        let _ = std::fs::remove_dir_all(&raw);
    }

    #[test]
    fn a_classification_on_another_grid_is_skipped_rather_than_read() {
        let raw = scratch("mask-shape");
        let folder = scene(&raw, "2023-10-28");
        band(&folder, "optical_nir", 3, 3, &[0.4; 9]);
        // A 2x2 mask beside a 3x3 band: another window's classification, and
        // reading it here would put this pixel's cloud on that grid's pixel.
        band(&folder, "optical_mask", 2, 2, &[9.0; 4]);

        let (lon, lat) = centre(1, 1);
        let samples = series(&raw, "optical_nir", lon, lat);
        assert!(!samples[0].masked, "a mismatched mask is no mask");
        let value = samples[0].value.expect("the reading survives");
        assert!((value - 0.4).abs() < 1e-6, "{value}");
        let _ = std::fs::remove_dir_all(&raw);
    }

    #[test]
    fn ndvi_skips_a_folder_that_did_not_fetch_both_bands() {
        let raw = scratch("ndvi-one-band");
        band(&scene(&raw, "2023-10-28"), "optical_nir", 2, 2, &[0.4; 4]);
        let both = scene(&raw, "2023-11-12");
        band(&both, "optical_nir", 2, 2, &[0.4; 4]);
        band(&both, "optical_red", 2, 2, &[0.1; 4]);

        let (lon, lat) = centre(0, 0);
        let samples = ndvi_series(&raw, lon, lat);
        assert_eq!(samples.len(), 1, "a NIR-only folder measured no NDVI");
        assert_eq!(samples[0].label, "2023-11-12");
        let value = samples[0].value.expect("ndvi");
        assert!((value - 0.6).abs() < 1e-6, "{value}");
        let _ = std::fs::remove_dir_all(&raw);
    }

    #[test]
    fn ndvi_is_the_normalised_difference_and_a_nil_denominator_is_no_value() {
        let raw = scratch("ndvi-maths");
        let folder = scene(&raw, "2023-10-28");
        // Pixel 0 is vegetated: (0.4 - 0.1) / (0.4 + 0.1) = 0.6. Pixel 1 is the
        // degenerate case, NIR and red both nil, where the ratio is undefined.
        band(&folder, "optical_nir", 2, 1, &[0.4, 0.0]);
        band(&folder, "optical_red", 2, 1, &[0.1, 0.0]);

        let (lon, lat) = centre(0, 0);
        let vegetated = ndvi_series(&raw, lon, lat);
        assert_eq!(vegetated.len(), 1);
        assert!(!vegetated[0].masked);
        let value = vegetated[0].value.expect("ndvi");
        assert!((value - 0.6).abs() < 1e-6, "{value}");

        let (lon, lat) = centre(1, 0);
        let degenerate = ndvi_series(&raw, lon, lat);
        assert_eq!(degenerate.len(), 1, "the date is still in the series");
        assert!(
            degenerate[0].value.is_none(),
            "no ratio at a nil denominator, and never an infinity"
        );
        assert!(!degenerate[0].masked);
        let _ = std::fs::remove_dir_all(&raw);
    }

    #[test]
    fn ndvi_is_masked_by_the_same_classification_as_a_single_band() {
        let raw = scratch("ndvi-masked");
        let folder = scene(&raw, "2023-10-28");
        band(&folder, "optical_nir", 2, 1, &[0.4, 0.4]);
        band(&folder, "optical_red", 2, 1, &[0.1, 0.1]);
        band(&folder, "optical_mask", 2, 1, &[1.0, 9.0]);

        let (lon, lat) = centre(1, 0);
        let samples = ndvi_series(&raw, lon, lat);
        assert_eq!(samples.len(), 1);
        assert!(samples[0].masked, "cloud masks the index too");
        assert!(samples[0].value.is_none());
        let _ = std::fs::remove_dir_all(&raw);
    }

    #[test]
    fn a_median_composite_is_not_an_overpass_of_the_series() {
        let raw = scratch("composite");
        band(&scene(&raw, "2023-10-28"), "optical_nir", 2, 2, &[0.4; 4]);
        // The engine's own composite, by the label the route stamps…
        band(
            &scene(&raw, "2023-06-05_2024-08-11-median"),
            "optical_nir",
            2,
            2,
            &[0.9; 4],
        );
        // …and one only its manifest declares.
        let declared = scene(&raw, "season-2023");
        band(&declared, "optical_nir", 2, 2, &[0.9; 4]);
        std::fs::write(
            declared.join("scene.json"),
            br#"{"kind": "median composite", "date": "2023-12-31"}"#,
        )
        .expect("manifest");

        let (lon, lat) = centre(0, 0);
        let samples = series(&raw, "optical_nir", lon, lat);
        assert_eq!(samples.len(), 1, "one overpass, not the composites");
        assert_eq!(samples[0].label, "2023-10-28");
        let _ = std::fs::remove_dir_all(&raw);
    }

    #[test]
    fn a_label_that_is_not_a_date_takes_the_date_from_its_manifest() {
        let raw = scratch("dates");
        let named = scene(&raw, "run-7");
        band(&named, "optical_nir", 1, 1, &[0.4]);
        std::fs::write(named.join("scene.json"), br#"{"date": "2023-05-01"}"#).expect("manifest");
        // A folder with no manifest: its name is all the series can say.
        band(&scene(&raw, "run-9"), "optical_nir", 1, 1, &[0.4]);

        let (lon, lat) = centre(0, 0);
        let samples = series(&raw, "optical_nir", lon, lat);
        assert_eq!(samples.len(), 2);
        assert_eq!(samples[0].label, "run-7");
        assert_eq!(samples[0].date, "2023-05-01", "the manifest's date");
        assert_eq!(samples[1].label, "run-9");
        assert_eq!(samples[1].date, "run-9", "nothing better is known");
        let _ = std::fs::remove_dir_all(&raw);
    }
}

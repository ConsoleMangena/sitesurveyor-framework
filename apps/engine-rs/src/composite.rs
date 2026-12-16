//! A median composite of the overpasses a workspace already holds.
//!
//! One date is one atmosphere: a thin cirrus on the day the scene was taken is
//! in every number the scene produces. A median over several overpasses of the
//! same season removes what only one of them saw, and it needs no download —
//! each fetch lands in its own folder (`data/raw/sentinel-2/<date>/`), so the
//! scenes are already on disk and can be composed locally.
//!
//! The two halves of that are a folder walk and an arithmetic: [`discover`]
//! answers which overpasses of one band exist, [`median`] answers the value at
//! each pixel across them. What the median cannot do by itself is agree on a
//! grid, so the first raster is the composite's grid and the others are brought
//! onto it — the output's shape and georeferencing are the first scene's.

use std::path::{Path, PathBuf};

use crate::align::{resample, same_grid, Grid, Knob};
use crate::raster::Raster;

/// One fetched overpass of one band.
#[derive(Debug, Clone)]
pub struct Scene {
    /// The folder's label: a date for an overpass, a composite's own name.
    pub label: String,
    pub path: PathBuf,
}

/// The folder a fetch keeps Sentinel-2 in, one folder per acquisition or
/// composite below it.
const OPTICAL_FOLDER: &str = "sentinel-2";

/// The manifest a scene folder carries when the fetch wrote one.
const MANIFEST_FILE: &str = "scene.json";

/// The scenes a workspace holds for one band, oldest label first.
///
/// A scene is a folder under `data/raw/sentinel-2/` that holds `<band>.tif`, and
/// `Scene::path` is that file rather than the folder: one scene here is one
/// band's measurement. Folders are skipped when they cannot be an input:
///
/// - a folder without `<band>.tif` measured nothing of this band — a fetch
///   narrowed to other bands, or a folder a script left behind;
/// - a folder that is itself a composite, by label (`median`, `…-median`) or by
///   its manifest's `kind`. A median of medians would weigh a whole season as
///   heavily as a single overpass. The label is read because it is what the
///   engine names its own composites; the manifest because it is what the engine
///   records. A missing or unparseable manifest says nothing and keeps nobody
///   out, since only a declaration is evidence of a composite.
///
/// `from` and `to` bound the label inclusively and compare as strings: the labels
/// are dates, dates sort lexicographically, and `None` leaves that end open. A
/// provider's own annual composite (a GeoMAD folder such as `2023-annual`) wears
/// neither mark, so the request's bounds are what keep it out of a median.
///
/// An unreadable directory is no scenes rather than a failure: the signature has
/// nowhere to put an error and an empty set already means "fetch another date".
pub fn discover(raw: &Path, band: &str, from: Option<&str>, to: Option<&str>) -> Vec<Scene> {
    let Ok(read) = std::fs::read_dir(raw.join(OPTICAL_FOLDER)) else {
        return Vec::new();
    };
    let file = format!("{band}.tif");
    let mut scenes: Vec<Scene> = Vec::new();
    for item in read.flatten() {
        let folder = item.path();
        if !folder.is_dir() {
            continue;
        }
        let label = item.file_name().to_string_lossy().to_string();
        // Dot entries are the OS's and the editor's, not acquisitions.
        if label.starts_with('.') || !in_bounds(&label, from, to) {
            continue;
        }
        if is_composite_label(&label) || manifest_says_composite(&folder) {
            continue;
        }
        let band_file = folder.join(&file);
        if !band_file.is_file() {
            continue;
        }
        scenes.push(Scene {
            label,
            path: band_file,
        });
    }
    scenes.sort_by(|left, right| left.label.cmp(&right.label));
    scenes
}

/// Whether a label is inside the request's inclusive bounds.
fn in_bounds(label: &str, from: Option<&str>, to: Option<&str>) -> bool {
    let after_from = from.map(|from| label >= from).unwrap_or(true);
    let before_to = to.map(|to| label <= to).unwrap_or(true);
    after_from && before_to
}

/// Whether a folder's own name says it is a median composite: the suffix
/// `-median` the route stamps (`2023-06-05_2024-08-11-median`), or the bare
/// `median` it uses when the request named no window.
fn is_composite_label(label: &str) -> bool {
    label == "median" || label.ends_with("-median")
}

/// Whether the folder's manifest declares a median composite.
fn manifest_says_composite(folder: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(folder.join(MANIFEST_FILE)) else {
        return false;
    };
    let Ok(manifest) = serde_json::from_str::<serde_json::Value>(&text) else {
        return false;
    };
    manifest.get("kind").and_then(serde_json::Value::as_str) == Some("median composite")
}

/// Per-pixel median of the finite samples of `rasters`, on the first raster's
/// grid; later rasters are resampled onto it with bilinear.
///
/// The rules, in the order they decide a pixel:
///
/// - Only band 0 of each raster is read. A fetched band file holds one band, and
///   a median is one measurement per pixel per scene, so there is no second band
///   for the output to carry.
/// - A sample counts when it is finite and is not the raster's own NoData
///   sentinel. A hole is not a measurement: letting a `-9999` win a median of
///   reflectances would be a value no scene saw, so it is dropped exactly as a
///   NaN is. A pixel every raster dropped is NaN, never zero.
/// - An even count takes the mean of the two middle values — the interpolated
///   median — rather than one of them: with two scenes the answer is halfway
///   between, and neither scene's noise is privileged.
///
/// Rasters already on the first one's grid are read in place, so the ordinary
/// case (every overpass of one AOI fetched onto the same grid) costs no copy; a
/// scene on another grid, or one whose georeferencing cannot be read, is
/// resampled with [`Knob::Bilinear`] — a scene whose grid cannot be compared but
/// whose shape already matches the first is on the same pixel lattice and is
/// read in place. A later scene that is neither is refused.
///
/// Err when the slice is empty, when the first raster has no band or no
/// georeferencing (there is nothing to align to), or when a raster cannot be
/// indexed per pixel — no band at all, dimensions that overflow, or a band whose
/// length is not the shape's area. Every refusal names the raster by its index
/// and its band names, which is all a bare [`Raster`] can be pointed at.
pub fn median(rasters: &[Raster]) -> Result<Raster, String> {
    let Some(first) = rasters.first() else {
        return Err("a median needs at least one raster: there is nothing to compose".to_string());
    };
    let pixels = require_usable(0, first)?;
    let reference = first.georef.as_ref().ok_or_else(|| {
        format!(
            "{} carries no georeferencing, so there is no grid to compose the others onto",
            describe(0, first)
        )
    })?;
    let target = Grid {
        epsg: reference.epsg,
        origin_x: reference.origin_x,
        origin_y: reference.origin_y,
        scale_x: reference.scale_x,
        scale_y: reference.scale_y,
        width: first.width,
        height: first.height,
    };

    // Every raster is checked before a pixel is read: a scene the composite
    // cannot index is a refusal that names it, not a composite quietly built
    // from the scenes that happened to fit.
    for (index, raster) in rasters.iter().enumerate().skip(1) {
        require_usable(index, raster)?;
    }

    // One entry per raster: `None` when the scene already sits on the target
    // grid and its own samples are read in place, `Some` when it was resampled
    // and the samples are this function's. Copying the scenes that already agree
    // would double the footprint of the ordinary case.
    let mut aligned: Vec<Option<Vec<f64>>> = Vec::with_capacity(rasters.len());
    for (index, raster) in rasters.iter().enumerate() {
        let overlay = match raster.georef.as_ref() {
            Some(_) => {
                let grid = Grid::from_raster(raster)
                    .map_err(|error| format!("{} {error}", describe(index, raster)))?;
                if same_grid(&grid, &target) {
                    None
                } else {
                    let mut moved = resample(raster, &target, Knob::Bilinear).map_err(|error| {
                        format!(
                            "{} cannot be put on the first raster's grid: {error}",
                            describe(index, raster)
                        )
                    })?;
                    // `resample` answers one band per source band and band 0 was
                    // required above, so there is one to take; a multi-band scene
                    // contributes the band a single-band one does.
                    Some(moved.bands.swap_remove(0))
                }
            }
            // No grid to compare. A shape that is already the target's is the
            // same pixel lattice, so the samples line up by construction and
            // dropping them would throw away a real measurement.
            None if (raster.width, raster.height) == (first.width, first.height) => None,
            None => {
                return Err(format!(
                    "{} carries no georeferencing, so it cannot be placed on the first raster's {}x{} grid",
                    describe(index, raster),
                    first.width,
                    first.height
                ))
            }
        };
        aligned.push(overlay);
    }

    let mut samples: Vec<f64> = Vec::with_capacity(rasters.len());
    let mut composed: Vec<f64> = Vec::with_capacity(pixels);
    for pixel in 0..pixels {
        samples.clear();
        for (raster, overlay) in rasters.iter().zip(aligned.iter()) {
            let value = match overlay {
                Some(values) => values[pixel],
                None => raster.bands[0][pixel],
            };
            if !raster.is_nodata(value) {
                samples.push(value);
            }
        }
        composed.push(median_of(&mut samples));
    }

    Ok(Raster {
        width: first.width,
        height: first.height,
        bands: vec![composed],
        band_names: vec!["median".to_string()],
        georef: first.georef.clone(),
    })
}

/// The pixel count a raster's band 0 must hold, or a refusal naming it.
///
/// A raster with no band, dimensions whose area overflows, or a band whose
/// length is not that area cannot be indexed per pixel, and a composite read off
/// such a band would be a grid of whatever happened to sit next to the number.
fn require_usable(index: usize, raster: &Raster) -> Result<usize, String> {
    let pixels = (raster.width as usize)
        .checked_mul(raster.height as usize)
        .ok_or_else(|| format!("{} has dimensions that overflow", describe(index, raster)))?;
    let band = raster.band(0).ok_or_else(|| {
        format!(
            "{} carries no band, so it has nothing to compose",
            describe(index, raster)
        )
    })?;
    if pixels == 0 {
        return Err(format!("{} is empty", describe(index, raster)));
    }
    if band.len() != pixels {
        return Err(format!(
            "{} holds {} samples in band 0, not the {pixels} its shape needs",
            describe(index, raster),
            band.len()
        ));
    }
    Ok(pixels)
}

/// How a refusal points at a raster: the caller hands over a slice, so the index
/// and the band names are the only names it has.
fn describe(index: usize, raster: &Raster) -> String {
    format!(
        "raster {index} ({}x{}, {} band(s) [{}])",
        raster.width,
        raster.height,
        raster.bands.len(),
        raster.band_names.join(", ")
    )
}

/// The median of the samples, sorted in place first.
///
/// An even count takes the mean of the two middle values rather than one of
/// them, so four scenes at 1, 2, 3 and 4 answer 2.5. No sample is a measurement
/// when there are none: an empty slice is NaN, which is how a pixel no scene
/// measured leaves this function.
fn median_of(samples: &mut [f64]) -> f64 {
    if samples.is_empty() {
        return f64::NAN;
    }
    samples.sort_unstable_by(f64::total_cmp);
    let middle = samples.len() / 2;
    if samples.len() % 2 == 0 {
        (samples[middle - 1] + samples[middle]) / 2.0
    } else {
        samples[middle]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::raster::GeoRef;

    /// A north-up georeferencing in UTM 35S at one pixel size.
    fn north_up(origin_x: f64, origin_y: f64, scale: f64) -> GeoRef {
        GeoRef {
            epsg: 32735,
            origin_x,
            origin_y,
            scale_x: scale,
            scale_y: scale,
            nodata: Some(f64::NAN),
        }
    }

    /// The grid the median tests compose on unless one of them says otherwise.
    fn anchor() -> GeoRef {
        north_up(600_000.0, 7_800_000.0, 10.0)
    }

    /// A one-band raster, built directly: these tests are about the arithmetic
    /// of the median and the walking of a folder, not about TIFF decoding.
    fn one_band(width: u32, height: u32, values: Vec<f64>, georef: Option<GeoRef>) -> Raster {
        Raster {
            width,
            height,
            bands: vec![values],
            band_names: vec!["1".to_string()],
            georef,
        }
    }

    /// A one-band raster of one value everywhere, on the anchor grid.
    fn flat(width: u32, height: u32, value: f64) -> Raster {
        one_band(
            width,
            height,
            vec![value; (width * height) as usize],
            Some(anchor()),
        )
    }

    /// A scratch `data/raw` for the folder-walking tests: the walk cannot be
    /// tested without a tree, and the tree is made here rather than kept in the
    /// repo as a fixture.
    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "engine-composite-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("scratch raw");
        root
    }

    /// A scene folder holding `bands` as empty files: the walk cares which files
    /// exist, not what is in them.
    fn scene(raw: &Path, label: &str, bands: &[&str]) {
        let folder = raw.join(OPTICAL_FOLDER).join(label);
        std::fs::create_dir_all(&folder).expect("scene folder");
        for band in bands {
            std::fs::write(folder.join(format!("{band}.tif")), b"band").expect("band file");
        }
    }

    fn labels(scenes: &[Scene]) -> Vec<String> {
        scenes.iter().map(|scene| scene.label.clone()).collect()
    }

    #[test]
    fn three_flat_scenes_answer_the_middle_one() {
        let out = median(&[flat(2, 2, 0.9), flat(2, 2, 0.2), flat(2, 2, 0.5)]).expect("median");
        assert_eq!((out.width, out.height), (2, 2));
        assert_eq!(out.bands.len(), 1, "one band out");
        assert_eq!(out.band_names, vec!["median".to_string()]);
        for value in &out.bands[0] {
            assert!((value - 0.5).abs() < 1e-12, "{value}");
        }
    }

    #[test]
    fn an_even_count_takes_the_mean_of_the_two_middle_values() {
        // 4, 1, 3 and 2: the middle two are 2 and 3, so the answer is 2.5 — not
        // one of the scenes' own numbers, which is the whole point of the rule.
        let out = median(&[
            flat(2, 2, 4.0),
            flat(2, 2, 1.0),
            flat(2, 2, 3.0),
            flat(2, 2, 2.0),
        ])
        .expect("median");
        for value in &out.bands[0] {
            assert!((value - 2.5).abs() < 1e-12, "{value}");
        }
        // Two scenes are the same rule: halfway, not the lower or the upper.
        let pair = median(&[flat(1, 1, 10.0), flat(1, 1, 20.0)]).expect("median");
        assert!(
            (pair.bands[0][0] - 15.0).abs() < 1e-12,
            "{}",
            pair.bands[0][0]
        );
    }

    #[test]
    fn a_hole_in_one_scene_is_skipped_and_the_rest_decide() {
        // Pixel 0 is measured three times (1, 3, 7) and answers 3; pixel 1 is
        // not measured by the third scene, so the median of 1 and 9 is halfway.
        let out = median(&[
            one_band(2, 2, vec![1.0, 1.0, 1.0, 1.0], Some(anchor())),
            one_band(2, 2, vec![3.0, 9.0, 3.0, 3.0], Some(anchor())),
            one_band(2, 2, vec![7.0, f64::NAN, 7.0, 7.0], Some(anchor())),
        ])
        .expect("median");
        assert!((out.bands[0][0] - 3.0).abs() < 1e-12, "{}", out.bands[0][0]);
        assert!(
            (out.bands[0][1] - 5.0).abs() < 1e-12,
            "the hole is not a sample: {}",
            out.bands[0][1]
        );
        assert!((out.bands[0][2] - 3.0).abs() < 1e-12);
    }

    #[test]
    fn a_pixel_no_scene_measured_stays_nan() {
        let out = median(&[
            one_band(2, 2, vec![1.0, f64::NAN, 1.0, 1.0], Some(anchor())),
            one_band(2, 2, vec![3.0, f64::NAN, 3.0, 3.0], Some(anchor())),
            one_band(2, 2, vec![7.0, f64::NAN, 7.0, 7.0], Some(anchor())),
        ])
        .expect("median");
        assert!(out.bands[0][1].is_nan(), "{}", out.bands[0][1]);
        assert!(!out.bands[0][1].is_finite());
        // Nothing measured anywhere is NaN everywhere, never zero.
        let nothing = median(&[
            one_band(1, 1, vec![f64::NAN], Some(anchor())),
            one_band(1, 1, vec![f64::NAN], Some(anchor())),
        ])
        .expect("median");
        assert!(nothing.bands[0][0].is_nan());
    }

    #[test]
    fn a_nodata_sentinel_is_skipped_like_a_hole() {
        // -9999 is the scene saying "no measurement here". Averaged in, it
        // would answer about -2500 for a reflectance neither scene saw.
        let sentinel = GeoRef {
            nodata: Some(-9999.0),
            ..anchor()
        };
        let out = median(&[
            one_band(2, 1, vec![-9999.0, 4.0], Some(sentinel)),
            one_band(2, 1, vec![5.0, 6.0], Some(anchor())),
        ])
        .expect("median");
        assert!(
            (out.bands[0][0] - 5.0).abs() < 1e-12,
            "the sentinel must not be a sample: {}",
            out.bands[0][0]
        );
        assert!((out.bands[0][1] - 5.0).abs() < 1e-12);
    }

    #[test]
    fn a_finer_scene_is_resampled_onto_the_first_grid() {
        // The first scene sets the grid at 20 m; the second is the same corner
        // at 10 m, so it has to be brought down before it can vote.
        let first = one_band(
            2,
            2,
            vec![0.0; 4],
            Some(north_up(600_000.0, 7_800_000.0, 20.0)),
        );
        let values: Vec<f64> = (0..16).map(|index| (index % 4) as f64).collect();
        let finer = one_band(4, 4, values, Some(north_up(600_000.0, 7_800_000.0, 10.0)));
        let out = median(&[first, finer]).expect("median");
        assert_eq!(
            (out.width, out.height),
            (2, 2),
            "the output is the first raster's shape"
        );
        // Target pixel (0, 0) sits at source fractional (0.5, 0.5), between
        // columns 0 and 1: 0.5, so the median of 0 and 0.5 is 0.25. Target
        // (1, 0) sits at (2.5, 0.5), between columns 2 and 3: 2.5, so 1.25.
        assert!(
            (out.bands[0][0] - 0.25).abs() < 1e-12,
            "a bilinear sample was not taken: {}",
            out.bands[0][0]
        );
        assert!(
            (out.bands[0][1] - 1.25).abs() < 1e-12,
            "{}",
            out.bands[0][1]
        );
        let reference = out.georef.as_ref().expect("georef");
        assert_eq!(reference.epsg, 32735);
        assert_eq!(reference.origin_x, 600_000.0);
        assert_eq!(reference.origin_y, 7_800_000.0);
        assert_eq!(reference.scale_y, 20.0, "the first raster's pixel size");
    }

    #[test]
    fn a_scene_with_no_grid_is_read_in_place_when_its_shape_already_matches() {
        let framed = flat(2, 2, 2.0);
        let bare = one_band(2, 2, vec![4.0; 4], None);
        let out = median(&[framed, bare]).expect("median");
        assert!((out.bands[0][0] - 3.0).abs() < 1e-12, "{}", out.bands[0][0]);
        assert_eq!((out.width, out.height), (2, 2));
        assert_eq!(out.georef.as_ref().expect("georef").origin_x, 600_000.0);
    }

    #[test]
    fn discover_finds_the_dated_folders_sorted_and_skips_a_composite() {
        let raw = scratch("discover");
        scene(&raw, "2024-08-11", &["optical_red"]);
        scene(&raw, "2023-10-28", &["optical_red", "optical_nir"]);
        scene(&raw, "2023-06-05_2024-08-11-median", &["optical_red"]);
        scene(&raw, "median", &["optical_red"]);
        // A folder that held no red measurement is not a red scene.
        scene(&raw, "2023-12-01", &["optical_nir"]);

        let found = discover(&raw, "optical_red", None, None);
        assert_eq!(labels(&found), vec!["2023-10-28", "2024-08-11"]);
        assert_eq!(
            found[0].path,
            raw.join(OPTICAL_FOLDER)
                .join("2023-10-28")
                .join("optical_red.tif"),
            "the scene path is the band's own file"
        );
        // The other band walks the same folders and finds its own file.
        assert_eq!(
            labels(&discover(&raw, "optical_nir", None, None)),
            vec!["2023-10-28", "2023-12-01"]
        );
        let _ = std::fs::remove_dir_all(&raw);
    }

    #[test]
    fn discover_honours_the_label_bounds_inclusively() {
        let raw = scratch("bounds");
        for label in ["2023-06-05", "2023-10-28", "2024-01-14"] {
            scene(&raw, label, &["optical_red"]);
        }
        // A bound names a label that is in, not the first one that is out.
        assert_eq!(
            labels(&discover(
                &raw,
                "optical_red",
                Some("2023-06-05"),
                Some("2023-10-28")
            )),
            vec!["2023-06-05", "2023-10-28"]
        );
        assert_eq!(
            labels(&discover(&raw, "optical_red", Some("2023-10-01"), None)),
            vec!["2023-10-28", "2024-01-14"]
        );
        assert_eq!(
            labels(&discover(&raw, "optical_red", None, Some("2023-12-31"))),
            vec!["2023-06-05", "2023-10-28"]
        );
        assert!(
            discover(&raw, "optical_red", Some("2025-01-01"), None).is_empty(),
            "a window past every overpass is no scenes"
        );
        let _ = std::fs::remove_dir_all(&raw);
    }

    #[test]
    fn discover_skips_a_folder_whose_manifest_declares_a_median_composite() {
        let raw = scratch("manifest");
        scene(&raw, "2023-08-01", &["optical_red"]);
        std::fs::write(
            raw.join(OPTICAL_FOLDER).join("2023-08-01/scene.json"),
            br#"{"kind": "median composite", "label": "2023-08-01"}"#,
        )
        .expect("manifest");
        // A manifest describing an overpass keeps the folder in.
        scene(&raw, "2023-09-01", &["optical_red"]);
        std::fs::write(
            raw.join(OPTICAL_FOLDER).join("2023-09-01/scene.json"),
            br#"{"coverage": "s2_l2a", "scene": "S2B_MSIL2A_20230901", "date": "2023-09-01"}"#,
        )
        .expect("manifest");
        // A manifest nobody can parse says nothing, and a missing one is fine.
        scene(&raw, "2023-09-15", &["optical_red"]);
        std::fs::write(
            raw.join(OPTICAL_FOLDER).join("2023-09-15/scene.json"),
            b"not json at all",
        )
        .expect("manifest");

        assert_eq!(
            labels(&discover(&raw, "optical_red", None, None)),
            vec!["2023-09-01", "2023-09-15"]
        );
        let _ = std::fs::remove_dir_all(&raw);
    }

    #[test]
    fn discover_of_a_band_with_no_scenes_is_empty() {
        let raw = scratch("no-band");
        scene(&raw, "2023-06-05", &["optical_red"]);
        assert!(discover(&raw, "optical_swir_2", None, None).is_empty());
        // A workspace that has fetched nothing optical has no folder to read,
        // which is zero scenes rather than a panic.
        assert!(discover(&raw.join("nowhere"), "optical_red", None, None).is_empty());
        let _ = std::fs::remove_dir_all(&raw);
    }

    #[test]
    fn a_composite_refuses_what_it_cannot_compose() {
        let error = median(&[]).expect_err("nothing to compose");
        assert!(error.contains("at least one"), "{error}");

        let mut no_band = flat(2, 2, 1.0);
        no_band.bands.clear();
        no_band.band_names.clear();
        let error = median(&[no_band]).expect_err("no band");
        assert!(error.contains("raster 0"), "{error}");
        assert!(error.contains("no band"), "{error}");

        // The first raster is the grid: without a georeferencing there is none.
        let error = median(&[one_band(2, 2, vec![1.0; 4], None)]).expect_err("no grid");
        assert!(error.contains("raster 0"), "{error}");
        assert!(error.contains("georeferencing"), "{error}");

        // A band that is not its shape's area cannot be indexed per pixel.
        let short = one_band(2, 2, vec![1.0, 2.0, 3.0], Some(anchor()));
        let error = median(&[flat(2, 2, 1.0), short]).expect_err("short band");
        assert!(error.contains("raster 1"), "{error}");
        assert!(error.contains("3 samples"), "{error}");

        // A later scene with no grid and another shape cannot be placed at all.
        let error = median(&[flat(2, 2, 1.0), one_band(4, 4, vec![2.0; 16], None)])
            .expect_err("unplaceable");
        assert!(error.contains("raster 1"), "{error}");
        assert!(error.contains("4x4"), "{error}");
        assert!(error.contains("georeferencing"), "{error}");
    }
}

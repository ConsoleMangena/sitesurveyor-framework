//! Terrain and index products derived from what a workspace already fetched.
//!
//! A method reads prepared evidence from `data/external`: slope from the DEM,
//! TPI for a landform screen, a hillshade for the operator's own eye, NDVI from
//! the optical bands. Nothing produced those, so every method card ended in
//! "prepare it before running". These are the maths, pure and testable: one
//! input raster in, one single-band raster out.
//!
//! Every function keeps the source's georeferencing so the output draws where
//! it belongs, and returns a raster of the same shape.
//!
//! Slope, aspect and hillshade share Horn's 3×3 kernel, the one GDAL and ESRI
//! both call the default, because a product compared against either has to
//! agree with it. Rows run north to south and columns west to east, as the
//! decoded grid does, so the gradient's first component grows eastward and its
//! second northward. At the border the neighbourhood is clamped — the edge pixel
//! reuses itself — rather than left NaN: a NaN frame around an otherwise good
//! DEM reads as "no evidence here", which is a claim the input never made. What
//! really is missing stays missing: a pixel whose own sample or any of the nine
//! neighbours is NaN or the file's NoData comes out NaN, never a gradient taken
//! around a hole.
//!
//! Missing evidence is written as NaN. The NoData tag travels inside the cloned
//! georeferencing untouched, so an output from a DEM tagged −9999 describes its
//! holes as −9999 while the samples themselves are NaN; rewriting the tag would
//! be a change to the georeferencing these functions promise to copy.

use crate::raster::Raster;

/// The samples of a raster's first band, refused when the raster cannot supply
/// them: no bands at all, a band with no samples, or a band whose length is not
/// the width × height the raster claims — a malformed grid would otherwise be
/// indexed past its end. `role` names the raster in the message, which ends up
/// in a job log.
fn band_zero<'a>(raster: &'a Raster, role: &str) -> Result<&'a [f64], String> {
    let band = raster
        .band(0)
        .ok_or_else(|| format!("{role} has no bands"))?;
    if band.is_empty() {
        return Err(format!("{role} has no pixels"));
    }
    if band.len() as u64 != raster.width as u64 * raster.height as u64 {
        return Err(format!(
            "{role}'s first band holds {} samples for a {}×{} grid",
            band.len(),
            raster.width,
            raster.height
        ));
    }
    Ok(band)
}

/// The DEM's pixel count, after the checks every terrain product shares: a band
/// with samples in it, and a cell size that is a finite number of metres above
/// zero. The message names the value it refused, because the caller prints it
/// to an operator who has to find out where it came from.
fn dem_pixels(dem: &Raster, cell_m: f64) -> Result<usize, String> {
    let band = band_zero(dem, "the DEM")?;
    if !(cell_m.is_finite() && cell_m > 0.0) {
        return Err(format!(
            "the cell size must be a finite number of metres above zero, got {cell_m}"
        ));
    }
    Ok(band.len())
}

/// Horn's gradient at one pixel as (eastward, northward) rise per metre of run,
/// or `None` when the pixel itself or any of its nine samples is missing.
///
/// The kernel, with the window clamped to the grid so an edge pixel stands in
/// for its own out-of-range neighbours:
///
/// ```text
/// a b c                        (c + 2f + i) - (a + 2d + g)
/// d e f    dz/dx (east) = --------------------------------
/// g h i                            8 * cell_m
///
///          dz/dy (north) = the same with the north row a b c minus the south
///          row g h i, so a surface rising to the north gives a positive value
/// ```
///
/// Horn's weights are what make a plane come out exact: on a tilted plane every
/// sample is the plane's own value, so the kernel reproduces its gradient to the
/// last bit and only curvature is smoothed.
fn horn_gradient(dem: &Raster, col: i64, row: i64, cell_m: f64) -> Option<(f64, f64)> {
    let last_col = dem.width as i64 - 1;
    let last_row = dem.height as i64 - 1;
    // `Raster::sample` is the one place that decides what "missing" means: out
    // of the grid, non-finite, or the NoData value the file declared. Clamping
    // first means the first of those cannot happen here.
    let at = |dcol: i64, drow: i64| {
        dem.sample(
            0,
            (col + dcol).clamp(0, last_col),
            (row + drow).clamp(0, last_row),
        )
    };
    // The centre counts: a pixel with no elevation of its own has no gradient,
    // whatever its neighbours say.
    at(0, 0)?;
    let a = at(-1, -1)?;
    let b = at(0, -1)?;
    let c = at(1, -1)?;
    let d = at(-1, 0)?;
    let f = at(1, 0)?;
    let g = at(-1, 1)?;
    let h = at(0, 1)?;
    let i = at(1, 1)?;
    let eight_cells = 8.0 * cell_m;
    Some((
        ((c + 2.0 * f + i) - (a + 2.0 * d + g)) / eight_cells,
        ((a + 2.0 * b + c) - (g + 2.0 * h + i)) / eight_cells,
    ))
}

/// The compass bearing the ground falls away along. Downhill points against the
/// gradient, and a bearing is measured clockwise from north, so the angle is
/// `atan2(−dz/dx, −dz/dy)` — east component over north component. Flat ground
/// has no direction to fall in and answers −1, the value GDAL writes for it.
fn compass_degrees(dz_dx: f64, dz_dy: f64) -> f64 {
    if dz_dx == 0.0 && dz_dy == 0.0 {
        return -1.0;
    }
    let degrees = (-dz_dx).atan2(-dz_dy).to_degrees();
    if degrees < 0.0 {
        degrees + 360.0
    } else {
        degrees
    }
}

/// One band of values on the source's grid, named for the layer list. Shape and
/// georeferencing are the whole contract with the caller that writes this out.
fn product(source: &Raster, name: &str, values: Vec<f64>) -> Raster {
    Raster {
        width: source.width,
        height: source.height,
        bands: vec![values],
        band_names: vec![name.to_string()],
        georef: source.georef.clone(),
    }
}

/// Slope in degrees from a DEM, over the 3×3 neighbourhood.
///
/// Horn's kernel gives the rise per metre of run eastward and northward; the
/// slope is the length of that gradient put through `atan`, so it is the angle
/// the steepest path makes with the horizontal, and a 1 m rise per 1 m run is
/// 45 degrees. The cell size is the run: the same DEM read at 10 m and at 30 m
/// is two different slopes, which is why it is a parameter and not a field.
///
/// A `cell_m` that is not a finite positive number, a DEM with no bands and a
/// DEM with no pixels are all refused by name rather than silently defaulted —
/// a slope of the wrong steepness is worse than no slope.
pub fn slope_degrees(dem: &Raster, cell_m: f64) -> Result<Raster, String> {
    let pixels = dem_pixels(dem, cell_m)?;
    let stride = dem.width as usize;
    let mut values = vec![f64::NAN; pixels];
    for row in 0..dem.height as i64 {
        for col in 0..dem.width as i64 {
            if let Some((dz_dx, dz_dy)) = horn_gradient(dem, col, row, cell_m) {
                values[row as usize * stride + col as usize] =
                    dz_dx.hypot(dz_dy).atan().to_degrees();
            }
        }
    }
    Ok(product(dem, "slope", values))
}

/// Aspect in degrees clockwise from north (0 = north, 90 = east).
///
/// The direction the ground faces is the direction it sheds water, which is
/// downhill: a slope rising to the east falls to the west and faces 270, and
/// that is the one thing about aspect that is easy to invert. Flat ground is
/// −1 rather than 0, because 0 already means a north-facing slope and a plateau
/// faces nothing. Values therefore run over [−1, 360).
pub fn aspect_degrees(dem: &Raster, cell_m: f64) -> Result<Raster, String> {
    let pixels = dem_pixels(dem, cell_m)?;
    let stride = dem.width as usize;
    let mut values = vec![f64::NAN; pixels];
    for row in 0..dem.height as i64 {
        for col in 0..dem.width as i64 {
            if let Some((dz_dx, dz_dy)) = horn_gradient(dem, col, row, cell_m) {
                values[row as usize * stride + col as usize] = compass_degrees(dz_dx, dz_dy);
            }
        }
    }
    Ok(product(dem, "aspect", values))
}

/// Hillshade 0..1 from a DEM, for the light an operator reads relief by.
///
/// The sun sits at `azimuth_deg` clockwise from north and `altitude_deg` above
/// the horizon — 315 and 45 are the values cartographers settled on, light from
/// the north-west, because a knob lit from the south-east reads as a hollow.
/// The result is the cosine of the angle between the surface normal and the
/// direction of the sun, so a flat tile at altitude 45 is sin(45°) everywhere,
/// and it is scaled to 0..=1 rather than the 0..255 an eight-bit image wants:
/// the caller decides how to quantise, and a float keeps a grey ramp monotonic.
///
/// Slopes facing away from the sun go negative and are clamped to 0; a normal
/// turned past the light is a shadow either way. An azimuth outside [0, 360] or
/// an altitude outside (0, 90] is refused by name: a negative altitude is a sun
/// under the ground, and it would light the relief upside down without saying
/// so.
pub fn hillshade(
    dem: &Raster,
    cell_m: f64,
    azimuth_deg: f64,
    altitude_deg: f64,
) -> Result<Raster, String> {
    let pixels = dem_pixels(dem, cell_m)?;
    if !(0.0..=360.0).contains(&azimuth_deg) {
        return Err(format!(
            "the hillshade azimuth must be within [0, 360] degrees clockwise from north, got {azimuth_deg}"
        ));
    }
    if !(altitude_deg > 0.0 && altitude_deg <= 90.0) {
        return Err(format!(
            "the hillshade altitude must be within (0, 90] degrees above the horizon, got {altitude_deg}"
        ));
    }
    let azimuth = azimuth_deg.to_radians();
    let altitude = altitude_deg.to_radians();
    let (sin_azimuth, cos_azimuth) = azimuth.sin_cos();
    let (sin_altitude, cos_altitude) = altitude.sin_cos();
    let stride = dem.width as usize;
    let mut values = vec![f64::NAN; pixels];
    for row in 0..dem.height as i64 {
        for col in 0..dem.width as i64 {
            let Some((dz_dx, dz_dy)) = horn_gradient(dem, col, row, cell_m) else {
                continue;
            };
            // The unit normal is (-dz/dx, -dz/dy, 1)/|…|; the unit vector toward
            // the sun is (sin A cos H, cos A cos H, sin H) in (east, north, up).
            // Their dot product is the cosine of the incidence angle. It is the
            // same number as ESRI's cos(zenith)·cos(slope) +
            // sin(zenith)·sin(slope)·cos(A - aspect), multiplied out — and this
            // form needs no aspect, so flat ground needs no special case either.
            let illumination = (sin_altitude
                - cos_altitude * (dz_dx * sin_azimuth + dz_dy * cos_azimuth))
                / (1.0 + dz_dx * dz_dx + dz_dy * dz_dy).sqrt();
            values[row as usize * stride + col as usize] = illumination.clamp(0.0, 1.0);
        }
    }
    Ok(product(dem, "hillshade", values))
}

/// Terrain position index: the centre minus the mean of a disc, so ridges are
/// positive and hollows negative.
///
/// The disc is centred on the pixel and covers the pixels whose centres lie
/// within `round(radius_m / cell_m)` cells of it, that radius never being less
/// than one: a disc smaller than a pixel is still that pixel's neighbours. The
/// centre itself is not part of its own neighbourhood — including it would drag
/// every reading toward zero by a factor of the disc's size — so a pixel whose
/// disc holds nothing else at all is NaN, as a one-pixel raster is.
///
/// Missing samples are skipped rather than poisoning the mean: a hole in a DEM
/// is an absent measurement, not a measurement of nothing, and the mean is taken
/// over the neighbours that exist. A pixel whose own sample is missing is NaN,
/// since it has nothing to compare against.
///
/// The disc is walked pixel by pixel, so cost grows with its area; the radius is
/// capped at the raster's larger side because a disc bigger than the grid sees
/// no more than the grid does. A radius that is not a positive number falls back
/// to the one-pixel minimum instead of failing the run — it is a screen width,
/// not evidence.
pub fn tpi(dem: &Raster, radius_m: f64, cell_m: f64) -> Result<Raster, String> {
    let pixels = dem_pixels(dem, cell_m)?;
    let radius = disc_radius(dem, radius_m, cell_m);
    let squared = radius * radius;
    let stride = dem.width as usize;
    let mut values = vec![f64::NAN; pixels];
    for row in 0..dem.height as i64 {
        for col in 0..dem.width as i64 {
            let Some(centre) = dem.sample(0, col, row) else {
                continue;
            };
            let mut sum = 0.0;
            let mut count = 0u32;
            for drow in -radius..=radius {
                for dcol in -radius..=radius {
                    if dcol == 0 && drow == 0 {
                        continue;
                    }
                    if dcol * dcol + drow * drow > squared {
                        continue;
                    }
                    // Off the grid or NoData: absent from this mean, not a zero
                    // in it.
                    if let Some(neighbour) = dem.sample(0, col + dcol, row + drow) {
                        sum += neighbour;
                        count += 1;
                    }
                }
            }
            if count > 0 {
                values[row as usize * stride + col as usize] = centre - sum / f64::from(count);
            }
        }
    }
    Ok(product(dem, "tpi", values))
}

/// The disc radius in whole pixels: `round(radius_m / cell_m)`, at least one,
/// and never larger than the raster's larger side. The upper bound also keeps a
/// nonsense ratio — a metre of radius over a near-zero cell — from asking for a
/// walk that cannot finish. `f64 as i64` saturates in Rust, so an infinite
/// quotient arrives as `i64::MAX` and the bound catches it.
fn disc_radius(dem: &Raster, radius_m: f64, cell_m: f64) -> i64 {
    if !(radius_m.is_finite() && radius_m > 0.0) {
        return 1;
    }
    let wanted = (radius_m / cell_m).round().max(1.0);
    (wanted as i64).min(dem.width.max(dem.height) as i64)
}

/// NDVI from two single-band rasters: (NIR − Red) / (NIR + Red), NaN where the
/// denominator vanishes, never ±inf.
///
/// An input may carry more than one band — a fetch writes one band per file, but
/// nothing here depends on that — and band 0 is the one read. The two grids must
/// match in shape, and a mismatch is refused with both shapes named: resampling
/// one onto the other is a decision for a caller that knows which grid the run
/// is on, not for the arithmetic.
///
/// The quotient is NaN when either sample is missing or non-finite and when the
/// denominator is zero, which is what a pixel of two black reflectances gives;
/// a division by that zero would be ±inf, and an infinity in a colour ramp
/// flattens everything else to one end of it. The output keeps the NIR raster's
/// georeferencing, the first argument being the one that names the grid.
pub fn ndvi(nir: &Raster, red: &Raster) -> Result<Raster, String> {
    if nir.width != red.width || nir.height != red.height {
        return Err(format!(
            "NDVI needs two rasters of the same size: NIR is {}×{}, red is {}×{}",
            nir.width, nir.height, red.width, red.height
        ));
    }
    let nir_band = band_zero(nir, "the NIR raster")?;
    let red_band = band_zero(red, "the red raster")?;
    let mut values = vec![f64::NAN; nir_band.len()];
    for (pixel, value) in values.iter_mut().enumerate() {
        let near_infrared = nir_band[pixel];
        let visible_red = red_band[pixel];
        if nir.is_nodata(near_infrared) || red.is_nodata(visible_red) {
            continue;
        }
        let denominator = near_infrared + visible_red;
        if denominator == 0.0 {
            continue;
        }
        let ratio = (near_infrared - visible_red) / denominator;
        // Finite samples can still overflow the subtraction: 1.7e308 against
        // -5e307 is an infinity, while their sum stays finite, so the zero
        // denominator check above does not catch it. NaN, not infinity, is what
        // a missing reading looks like downstream.
        if ratio.is_finite() {
            *value = ratio;
        }
    }
    Ok(product(nir, "ndvi", values))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::raster::GeoRef;

    /// The georeferencing a fetched product carries: UTM, north-up, 30 m.
    fn georef() -> GeoRef {
        GeoRef {
            epsg: 32735,
            origin_x: 500_000.0,
            origin_y: 8_000_000.0,
            scale_x: 30.0,
            scale_y: 30.0,
            nodata: Some(f64::NAN),
        }
    }

    /// A single-band raster from row-major values; the shape has to hold them.
    fn grid(width: u32, height: u32, values: Vec<f64>) -> Raster {
        assert_eq!(
            values.len(),
            (width * height) as usize,
            "the test grid must hold its values"
        );
        Raster {
            width,
            height,
            bands: vec![values],
            band_names: vec!["1".to_string()],
            georef: Some(georef()),
        }
    }

    /// A raster whose elevation is a function of (col, row).
    fn plane(width: u32, height: u32, elevation: impl Fn(i64, i64) -> f64) -> Raster {
        let mut values = Vec::with_capacity((width * height) as usize);
        for row in 0..height as i64 {
            for col in 0..width as i64 {
                values.push(elevation(col, row));
            }
        }
        grid(width, height, values)
    }

    fn at(raster: &Raster, col: i64, row: i64) -> f64 {
        raster.band(0).expect("one band")[(row * raster.width as i64 + col) as usize]
    }

    fn close(actual: f64, expected: f64) {
        assert!(
            (actual - expected).abs() < 1e-9,
            "expected {expected}, got {actual}"
        );
    }

    /// Georeferencing equality that treats a NaN tag on both sides as the same
    /// tag. Float products tag their holes with NaN and NaN never compares equal
    /// to itself, so the derived `PartialEq` cannot see an exact copy.
    fn same_georef(left: &Option<GeoRef>, right: &Option<GeoRef>) -> bool {
        let nodata = |a: Option<f64>, b: Option<f64>| match (a, b) {
            (Some(a), Some(b)) => a == b || (a.is_nan() && b.is_nan()),
            (None, None) => true,
            _ => false,
        };
        match (left, right) {
            (Some(left), Some(right)) => {
                left.epsg == right.epsg
                    && left.origin_x == right.origin_x
                    && left.origin_y == right.origin_y
                    && left.scale_x == right.scale_x
                    && left.scale_y == right.scale_y
                    && nodata(left.nodata, right.nodata)
            }
            (None, None) => true,
            _ => false,
        }
    }

    #[test]
    fn a_plane_rising_one_metre_per_metre_slopes_at_45_degrees() {
        // 1 m of rise per 1 m of run: atan(1) = 45. The interior is exact
        // because Horn's kernel reproduces a plane; the border column reuses
        // itself and is checked separately.
        let dem = plane(6, 6, |col, _row| col as f64);
        let slope = slope_degrees(&dem, 1.0).expect("slope");
        for row in 0..6 {
            for col in 1..5 {
                close(at(&slope, col, row), 45.0);
            }
        }
    }

    #[test]
    fn slope_reads_the_cell_size_as_the_run() {
        // 15 m of rise over a 30 m cell is a gradient of 0.5.
        let dem = plane(5, 5, |col, _row| col as f64 * 15.0);
        let slope = slope_degrees(&dem, 30.0).expect("slope");
        close(at(&slope, 2, 2), 0.5_f64.atan().to_degrees());
    }

    #[test]
    fn the_border_reuses_the_edge_pixel_instead_of_going_nan() {
        // Same 45-degree plane: the left edge reads the one-sided gradient Horn
        // gives when columns -1 and 0 are the same sample, (1 + 2 + 1) / 8 = 0.5
        // of the interior's run, and it is a number, not a hole.
        let dem = plane(5, 5, |col, _row| col as f64);
        let slope = slope_degrees(&dem, 1.0).expect("slope");
        for row in 0..5 {
            for col in 0..5 {
                let value = at(&slope, col, row);
                assert!(value.is_finite(), "({col}, {row}) is {value}");
            }
        }
        close(at(&slope, 0, 2), 0.5_f64.atan().to_degrees());
        close(at(&slope, 4, 2), 0.5_f64.atan().to_degrees());
    }

    #[test]
    fn a_missing_neighbour_makes_the_pixel_nan() {
        let mut values = vec![100.0; 25];
        values[2 * 5 + 1] = f64::NAN;
        let dem = grid(5, 5, values);
        let slope = slope_degrees(&dem, 30.0).expect("slope");
        // The hole itself, and two of the pixels whose window touches it.
        assert!(at(&slope, 1, 2).is_nan());
        assert!(at(&slope, 2, 2).is_nan());
        assert!(at(&slope, 0, 2).is_nan());
        // Two columns away the neighbour list no longer holds the hole, and flat
        // ground at 100 m everywhere is 0 degrees.
        close(at(&slope, 3, 2), 0.0);
    }

    #[test]
    fn a_north_facing_plane_has_aspect_zero_and_an_east_facing_one_ninety() {
        // Elevation rising to the south: the ground falls away northward.
        let north = plane(5, 5, |_col, row| row as f64 * 30.0);
        let aspect = aspect_degrees(&north, 30.0).expect("aspect");
        close(at(&aspect, 2, 2), 0.0);
        // Elevation falling eastward: the ground faces east.
        let east = plane(5, 5, |col, _row| -(col as f64) * 30.0);
        let aspect = aspect_degrees(&east, 30.0).expect("aspect");
        close(at(&aspect, 2, 2), 90.0);
        // And the inversion that is easy to get wrong: a slope rising to the
        // east faces west, which is 270, not 90.
        let west = plane(5, 5, |col, _row| col as f64 * 30.0);
        let aspect = aspect_degrees(&west, 30.0).expect("aspect");
        close(at(&aspect, 2, 2), 270.0);
    }

    #[test]
    fn flat_ground_has_no_aspect() {
        let flat = grid(4, 4, vec![17.0; 16]);
        let aspect = aspect_degrees(&flat, 30.0).expect("aspect");
        for value in aspect.band(0).expect("band") {
            close(*value, -1.0);
        }
    }

    #[test]
    fn aspect_stays_inside_its_range() {
        // A deterministic sawtooth, so every direction of fall turns up.
        let dem = plane(9, 9, |col, row| ((col * 7 + row * 13) % 11) as f64 * 3.0);
        let aspect = aspect_degrees(&dem, 30.0).expect("aspect");
        for value in aspect.band(0).expect("band") {
            assert!(*value >= -1.0 && *value < 360.0, "aspect {value}");
        }
    }

    #[test]
    fn flat_ground_hillshade_is_the_sine_of_the_altitude() {
        let flat = grid(4, 4, vec![250.0; 16]);
        let shade = hillshade(&flat, 30.0, 315.0, 45.0).expect("hillshade");
        let expected = 45.0_f64.to_radians().sin();
        for value in shade.band(0).expect("band") {
            close(*value, expected);
        }
        // Straight overhead the flat tile faces the sun: fully lit.
        let overhead = hillshade(&flat, 30.0, 0.0, 90.0).expect("hillshade");
        close(at(&overhead, 1, 1), 1.0);
    }

    #[test]
    fn hillshade_never_leaves_zero_to_one() {
        let dem = plane(9, 9, |col, row| ((col * 5 + row * 3) % 7) as f64 * 90.0);
        for azimuth in [0.0, 45.0, 315.0, 360.0] {
            for altitude in [0.5, 45.0, 90.0] {
                let shade = hillshade(&dem, 30.0, azimuth, altitude).expect("hillshade");
                for value in shade.band(0).expect("band") {
                    assert!(
                        (0.0..=1.0).contains(value),
                        "hillshade {value} at azimuth {azimuth}, altitude {altitude}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_slope_facing_the_light_is_fully_lit_and_the_far_side_is_dark() {
        // A 45-degree plane falling to the north-west: toward a sun at azimuth
        // 315 and altitude 45 its normal points along the light, so the cosine
        // is 1. Turned around, it faces away and clamps to 0.
        let rise = 0.5_f64.sqrt();
        let facing = plane(5, 5, |col, row| rise * (col + row) as f64 * 30.0);
        let shade = hillshade(&facing, 30.0, 315.0, 45.0).expect("hillshade");
        close(at(&shade, 2, 2), 1.0);
        let away = plane(5, 5, |col, row| -rise * (col + row) as f64 * 30.0);
        let shade = hillshade(&away, 30.0, 315.0, 45.0).expect("hillshade");
        close(at(&shade, 2, 2), 0.0);
    }

    #[test]
    fn hillshade_refuses_a_light_outside_its_range() {
        let flat = grid(3, 3, vec![10.0; 9]);
        let error = hillshade(&flat, 30.0, 400.0, 45.0).expect_err("azimuth past north");
        assert!(error.contains("got 400"), "{error}");
        let error = hillshade(&flat, 30.0, f64::NAN, 45.0).expect_err("azimuth NaN");
        assert!(error.contains("azimuth"), "{error}");
        let error = hillshade(&flat, 30.0, 315.0, 0.0).expect_err("sun on the horizon");
        assert!(error.contains("got 0"), "{error}");
        let error = hillshade(&flat, 30.0, 315.0, -5.0).expect_err("sun underground");
        assert!(error.contains("got -5"), "{error}");
        assert!(hillshade(&flat, 30.0, 315.0, 90.5).is_err());
    }

    #[test]
    fn tpi_reads_a_bump_as_a_ridge_and_its_ring_as_a_hollow() {
        let mut values = vec![0.0; 81];
        values[4 * 9 + 4] = 10.0;
        let dem = grid(9, 9, values);
        let index = tpi(&dem, 60.0, 30.0).expect("tpi"); // two cells
        assert!(at(&index, 4, 4) > 0.0, "centre {}", at(&index, 4, 4));
        for (col, row) in [
            (3, 3),
            (4, 3),
            (5, 3),
            (3, 4),
            (5, 4),
            (3, 5),
            (4, 5),
            (5, 5),
        ] {
            let value = at(&index, col, row);
            assert!(value < 0.0, "({col}, {row}) is {value}");
        }
        // Three cells out the disc no longer reaches the bump: flat, so zero.
        close(at(&index, 4, 7), 0.0);
    }

    #[test]
    fn tpi_excludes_the_centre_from_its_own_mean() {
        // 3x3, centre 10, the four orthogonal neighbours 0, radius one cell: the
        // centre reads 10 - 0 = 10. Counting the pixel in its own mean would
        // read 10 - (10 + 0 + 0 + 0 + 0)/5 = 8, so the two rules are 2 m apart.
        let mut values = vec![0.0; 9];
        values[4] = 10.0;
        let dem = grid(3, 3, values);
        let index = tpi(&dem, 30.0, 30.0).expect("tpi");
        close(at(&index, 1, 1), 10.0);
    }

    #[test]
    fn tpi_of_a_plane_is_zero_where_the_disc_is_complete() {
        // Every neighbour of a plane lies on it, and a disc is symmetric, so the
        // neighbour mean is the centre's own value: no relief, no index.
        let dem = plane(9, 9, |col, row| (col + row) as f64 * 10.0);
        let index = tpi(&dem, 60.0, 30.0).expect("tpi");
        close(at(&index, 4, 4), 0.0);
    }

    #[test]
    fn tpi_skips_a_missing_neighbour_instead_of_poisoning_the_mean() {
        // Radius one cell is the four orthogonal neighbours. Centre 10, north 5,
        // south and west 0, east missing: the mean is over the three that exist,
        // so the centre reads 10 - 5/3 rather than NaN.
        let mut values = vec![0.0; 9];
        values[4] = 10.0;
        values[1] = 5.0;
        values[5] = f64::NAN;
        let dem = grid(3, 3, values);
        let index = tpi(&dem, 30.0, 30.0).expect("tpi");
        close(at(&index, 1, 1), 10.0 - 5.0 / 3.0);
    }

    #[test]
    fn a_pixel_with_no_valid_neighbour_is_nan() {
        // One pixel has no other pixel in any disc.
        let single = grid(1, 1, vec![42.0]);
        let index = tpi(&single, 30.0, 30.0).expect("tpi");
        assert!(at(&index, 0, 0).is_nan());
        // And a centre that is itself missing has nothing to compare against.
        let mut values = vec![1.0; 9];
        values[4] = f64::NAN;
        let holed = grid(3, 3, values);
        let index = tpi(&holed, 30.0, 30.0).expect("tpi");
        assert!(at(&index, 1, 1).is_nan());
    }

    #[test]
    fn tpi_counts_the_radius_in_whole_pixels() {
        // The four diagonals at 100 each, the centre at 10. A 1.4-cell radius
        // rounds to one pixel, whose disc is the orthogonal neighbours only, so
        // the centre still reads its full 10. Two cells reach the diagonals and
        // drag it negative.
        let mut values = vec![0.0; 49];
        values[3 * 7 + 3] = 10.0;
        for (col, row) in [(2usize, 2usize), (4, 2), (2, 4), (4, 4)] {
            values[row * 7 + col] = 100.0;
        }
        let dem = grid(7, 7, values);
        let one = tpi(&dem, 42.0, 30.0).expect("tpi");
        close(at(&one, 3, 3), 10.0);
        let two = tpi(&dem, 60.0, 30.0).expect("tpi");
        assert!(at(&two, 3, 3) < 0.0, "centre {}", at(&two, 3, 3));
    }

    #[test]
    fn ndvi_is_the_normalised_difference() {
        let nir = grid(2, 2, vec![0.4, 0.5, 0.8, 0.2]);
        let red = grid(2, 2, vec![0.1, 0.1, 0.2, 0.2]);
        let index = ndvi(&nir, &red).expect("ndvi");
        close(at(&index, 0, 0), 0.6);
        close(at(&index, 1, 0), (0.5 - 0.1) / 0.6);
        close(at(&index, 0, 1), 0.6);
        close(at(&index, 1, 1), 0.0);
    }

    #[test]
    fn ndvi_of_two_zeros_is_nan_and_never_infinity() {
        let nir = grid(1, 4, vec![0.0, 1e308, f64::NAN, 1.7e308]);
        let red = grid(1, 4, vec![0.0, -1e308, 0.2, -5e307]);
        let index = ndvi(&nir, &red).expect("ndvi");
        assert!(at(&index, 0, 0).is_nan());
        // The denominator is zero here too: a reflectance of -1e308 is absurd,
        // but the product has to answer NaN rather than infinite.
        assert!(at(&index, 0, 1).is_nan());
        // A NaN sample is missing evidence and stays missing.
        assert!(at(&index, 0, 2).is_nan());
        // Here the difference overflows to infinity while the sum stays finite,
        // so it is the last guard, not the zero check, that keeps this NaN.
        assert!(at(&index, 0, 3).is_nan());
        for value in index.band(0).expect("band") {
            assert!(!value.is_infinite(), "{value}");
        }
        // Overflowing the denominator instead gives a finite zero, not a NaN.
        let huge = grid(1, 1, vec![1e308]);
        let also_huge = grid(1, 1, vec![1e308]);
        close(at(&ndvi(&huge, &also_huge).expect("ndvi"), 0, 0), 0.0);
    }

    #[test]
    fn ndvi_reads_band_zero_of_a_multi_band_raster() {
        let mut nir = grid(2, 2, vec![0.4; 4]);
        nir.bands.push(vec![9.0; 4]);
        nir.band_names.push("swir".to_string());
        let red = grid(2, 2, vec![0.1; 4]);
        let index = ndvi(&nir, &red).expect("ndvi");
        close(at(&index, 0, 0), 0.6);
    }

    #[test]
    fn ndvi_refuses_two_different_grids() {
        let nir = grid(4, 4, vec![0.5; 16]);
        let red = grid(3, 3, vec![0.5; 9]);
        let error = ndvi(&nir, &red).expect_err("different shapes");
        assert!(error.contains("4×4"), "{error}");
        assert!(error.contains("3×3"), "{error}");
    }

    #[test]
    fn a_dem_with_no_pixels_is_refused() {
        let empty = Raster {
            width: 0,
            height: 0,
            bands: vec![Vec::new()],
            band_names: vec!["1".to_string()],
            georef: Some(georef()),
        };
        for error in [
            slope_degrees(&empty, 30.0).expect_err("slope"),
            aspect_degrees(&empty, 30.0).expect_err("aspect"),
            hillshade(&empty, 30.0, 315.0, 45.0).expect_err("hillshade"),
            tpi(&empty, 30.0, 30.0).expect_err("tpi"),
        ] {
            assert!(error.contains("no pixels"), "{error}");
        }
        let bandless = Raster {
            bands: Vec::new(),
            ..empty
        };
        assert!(slope_degrees(&bandless, 30.0).is_err());
        assert!(ndvi(&bandless, &bandless).is_err());
    }

    #[test]
    fn a_cell_size_of_zero_is_refused_by_name() {
        let dem = grid(3, 3, vec![10.0; 9]);
        for error in [
            slope_degrees(&dem, 0.0).expect_err("slope"),
            aspect_degrees(&dem, 0.0).expect_err("aspect"),
            hillshade(&dem, 0.0, 315.0, 45.0).expect_err("hillshade"),
            tpi(&dem, 30.0, 0.0).expect_err("tpi"),
        ] {
            assert!(error.contains("cell size"), "{error}");
            assert!(error.contains("got 0"), "{error}");
        }
        assert!(slope_degrees(&dem, f64::NAN).is_err());
        assert!(tpi(&dem, 30.0, -30.0).is_err());
    }

    #[test]
    fn a_band_shorter_than_its_grid_is_refused() {
        let short = Raster {
            width: 4,
            height: 4,
            bands: vec![vec![1.0; 15]],
            band_names: vec!["1".to_string()],
            georef: None,
        };
        assert!(slope_degrees(&short, 30.0).is_err());
        assert!(aspect_degrees(&short, 30.0).is_err());
        assert!(hillshade(&short, 30.0, 315.0, 45.0).is_err());
        assert!(tpi(&short, 30.0, 30.0).is_err());
        assert!(ndvi(&short, &grid(4, 4, vec![1.0; 16])).is_err());
    }

    #[test]
    fn every_product_keeps_the_georeferencing_and_the_shape() {
        let dem = plane(5, 5, |col, row| (col * 3 + row) as f64);
        let nir = grid(5, 5, vec![0.6; 25]);
        let red = grid(5, 5, vec![0.2; 25]);
        let products = [
            ("slope", slope_degrees(&dem, 30.0).expect("slope")),
            ("aspect", aspect_degrees(&dem, 30.0).expect("aspect")),
            (
                "hillshade",
                hillshade(&dem, 30.0, 315.0, 45.0).expect("hillshade"),
            ),
            ("tpi", tpi(&dem, 60.0, 30.0).expect("tpi")),
            ("ndvi", ndvi(&nir, &red).expect("ndvi")),
        ];
        for (name, product) in products {
            assert_eq!(product.width, 5);
            assert_eq!(product.height, 5);
            assert_eq!(product.bands.len(), 1);
            assert_eq!(product.bands[0].len(), 25);
            assert_eq!(product.band_names, vec![name.to_string()]);
            assert!(
                same_georef(&product.georef, &dem.georef),
                "{name} did not keep the georeferencing"
            );
        }
        // A source without georeferencing stays without it: inventing one would
        // draw the product in the wrong place.
        let mut bare = grid(3, 3, vec![1.0; 9]);
        bare.georef = None;
        assert!(slope_degrees(&bare, 30.0).expect("slope").georef.is_none());
    }
}

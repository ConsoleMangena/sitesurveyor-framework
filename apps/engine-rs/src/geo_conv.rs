//! Projection conversions the tile renderer needs.
//!
//! No PROJ: the rasters this engine serves are in EPSG:4326, EPSG:3857, a UTM
//! zone (326xx/327xx) or EPSG:6933 (the cylindrical equal-area DE Africa WCS
//! answers in), and each of those has a closed-form conversion short enough to
//! write by hand and test by round-trip. Anything else is refused with a
//! sentence rather than rendered wrong.

const EARTH_R: f64 = 6_378_137.0;
/// Web Mercator sphere radius and the latitude it clamps to.
const MERCATOR_MAX_LAT: f64 = 85.05112878;

fn utm_central_meridian_deg(zone: u32) -> f64 {
    -183.0 + 6.0 * zone as f64
}

fn is_utm(epsg: u32) -> Option<(u32, bool)> {
    // (zone, southern hemisphere)
    match epsg {
        32601..=32660 => Some((epsg - 32600, false)),
        32701..=32760 => Some((epsg - 32700, true)),
        _ => None,
    }
}

/// Whether this module can convert for the EPSG code.
pub fn supported(epsg: u32) -> bool {
    epsg == 4326 || epsg == 3857 || epsg == 6933 || is_utm(epsg).is_some()
}

/// Model coordinates -> (longitude, latitude) in degrees.
pub fn to_lonlat(epsg: u32, x: f64, y: f64) -> Result<(f64, f64), String> {
    match epsg {
        4326 => Ok((x, y)),
        3857 => Ok(mercator_inverse(x, y)),
        6933 => Ok(cea_inverse(x, y)),
        _ => match is_utm(epsg) {
            Some((zone, south)) => Ok(utm_inverse(x, y, zone, south)),
            None => Err(format!(
                "EPSG:{epsg} is not a projection this engine renders (4326, 3857, 6933 and UTM zones are supported)"
            )),
        },
    }
}

/// (longitude, latitude) in degrees -> model coordinates.
pub fn from_lonlat(epsg: u32, lon: f64, lat: f64) -> Result<(f64, f64), String> {
    match epsg {
        4326 => Ok((lon, lat)),
        3857 => Ok(mercator_forward(lon, lat)),
        6933 => Ok(cea_forward(lon, lat)),
        _ => match is_utm(epsg) {
            Some((zone, south)) => Ok(utm_forward(lon, lat, zone, south)),
            None => Err(format!(
                "EPSG:{epsg} is not a projection this engine renders (4326, 3857, 6933 and UTM zones are supported)"
            )),
        },
    }
}

pub fn mercator_forward(lon: f64, lat: f64) -> (f64, f64) {
    let lat = lat.clamp(-MERCATOR_MAX_LAT, MERCATOR_MAX_LAT);
    let x = EARTH_R * lon.to_radians();
    // ln(tan(pi/4 + phi/2)) stays finite at the clamp bounds.
    (
        x,
        EARTH_R * ((lat.to_radians() / 2.0 + std::f64::consts::FRAC_PI_4).tan()).ln(),
    )
}

pub fn mercator_inverse(x: f64, y: f64) -> (f64, f64) {
    let lon = (x / EARTH_R).to_degrees();
    let lat = (2.0 * (y / EARTH_R).exp().atan() - std::f64::consts::FRAC_PI_2).to_degrees();
    (lon, lat)
}

/// EPSG:6933: cylindrical equal area, standard parallel 30 degrees.
const CEA_STANDARD_PARALLEL: f64 = 0.523_598_775_598_298_8; // 30 degrees in radians

pub fn cea_forward(lon: f64, lat: f64) -> (f64, f64) {
    let x = EARTH_R * lon.to_radians() * CEA_STANDARD_PARALLEL.cos();
    let y = EARTH_R * lat.to_radians().sin() / CEA_STANDARD_PARALLEL.cos();
    (x, y)
}

pub fn cea_inverse(x: f64, y: f64) -> (f64, f64) {
    let lon = (x / (EARTH_R * CEA_STANDARD_PARALLEL.cos())).to_degrees();
    let lat = ((y * CEA_STANDARD_PARALLEL.cos()) / EARTH_R)
        .clamp(-1.0, 1.0)
        .asin()
        .to_degrees();
    (lon, lat)
}

// WGS84 ellipsoid / UTM series (Snyder), good to well under a pixel at 30 m.
const UTM_K0: f64 = 0.9996;
const WGS84_A: f64 = 6_378_137.0;
const WGS84_F: f64 = 1.0 / 298.257_223_563;

fn utm_forward(lon: f64, lat: f64, zone: u32, south: bool) -> (f64, f64) {
    let e2 = WGS84_F * (2.0 - WGS84_F);
    let ep2 = e2 / (1.0 - e2);
    let phi = lat.to_radians();
    let lam = lon.to_radians() - utm_central_meridian_deg(zone).to_radians();
    let sin_phi = phi.sin();
    let cos_phi = phi.cos();
    let tan_phi = phi.tan();

    let m = WGS84_A
        * ((1.0 - e2 / 4.0 - 3.0 * e2 * e2 / 64.0 - 5.0 * e2.powi(3) / 256.0) * phi
            - (3.0 * e2 / 8.0 + 3.0 * e2 * e2 / 32.0 + 45.0 * e2.powi(3) / 1024.0)
                * (2.0 * phi).sin()
            + (15.0 * e2 * e2 / 256.0 + 45.0 * e2.powi(3) / 1024.0) * (4.0 * phi).sin()
            - (35.0 * e2.powi(3) / 3072.0) * (6.0 * phi).sin());

    let n = WGS84_A / (1.0 - e2 * sin_phi * sin_phi).sqrt();
    let t = tan_phi * tan_phi;
    let c = ep2 * cos_phi * cos_phi;
    let a = lam * cos_phi;

    let x = UTM_K0
        * n
        * (a + (1.0 - t + c) * a.powi(3) / 6.0
            + (5.0 - 18.0 * t + t * t + 72.0 * c - 58.0 * ep2) * a.powi(5) / 120.0)
        + 500_000.0;
    let mut y = UTM_K0
        * (m + n
            * tan_phi
            * (a * a / 2.0
                + (5.0 - t + 9.0 * c + 4.0 * c * c) * a.powi(4) / 24.0
                + (61.0 - 58.0 * t + t * t + 600.0 * c - 330.0 * ep2) * a.powi(6) / 720.0));
    if south {
        y += 10_000_000.0;
    }
    (x, y)
}

fn utm_inverse(x: f64, y: f64, zone: u32, south: bool) -> (f64, f64) {
    let e2 = WGS84_F * (2.0 - WGS84_F);
    let ep2 = e2 / (1.0 - e2);
    let x_off = x - 500_000.0;
    let mut y_val = y;
    if south {
        y_val -= 10_000_000.0;
    }
    let m = y_val / UTM_K0;
    let mu = m / (WGS84_A * (1.0 - e2 / 4.0 - 3.0 * e2 * e2 / 64.0 - 5.0 * e2.powi(3) / 256.0));
    let e1 = (1.0 - (1.0 - e2).sqrt()) / (1.0 + (1.0 - e2).sqrt());
    let phi1 = mu
        + (3.0 * e1 / 2.0 - 27.0 * e1.powi(3) / 32.0) * (2.0 * mu).sin()
        + (21.0 * e1 * e1 / 16.0 - 55.0 * e1.powi(4) / 32.0) * (4.0 * mu).sin()
        + (151.0 * e1.powi(3) / 96.0) * (6.0 * mu).sin()
        + (1097.0 * e1.powi(4) / 512.0) * (8.0 * mu).sin();

    let sin1 = phi1.sin();
    let cos1 = phi1.cos();
    let tan1 = phi1.tan();
    let c1 = ep2 * cos1 * cos1;
    let t1 = tan1 * tan1;
    let n1 = WGS84_A / (1.0 - e2 * sin1 * sin1).sqrt();
    let r1 = WGS84_A * (1.0 - e2) / (1.0 - e2 * sin1 * sin1).powf(1.5);
    let d = x_off / (n1 * UTM_K0);

    let lat = phi1
        - (n1 * tan1 / r1)
            * (d * d / 2.0
                - (5.0 + 3.0 * t1 + 10.0 * c1 - 4.0 * c1 * c1 - 9.0 * ep2) * d.powi(4) / 24.0
                + (61.0 + 90.0 * t1 + 298.0 * c1 + 45.0 * t1 * t1 - 252.0 * ep2 - 3.0 * c1 * c1)
                    * d.powi(6)
                    / 720.0);
    let lon = utm_central_meridian_deg(zone).to_radians()
        + (d - (1.0 + 2.0 * t1 + c1) * d.powi(3) / 6.0
            + (5.0 - 2.0 * c1 + 28.0 * t1 - 8.0 * c1 * c1 + 8.0 * ep2 + 24.0 * t1 * t1)
                * d.powi(5)
                / 120.0)
            / cos1;
    (lon.to_degrees(), lat.to_degrees())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utm_round_trips_a_zimbabwe_point() {
        let (x, y) = utm_forward(29.85, -19.5, 35, true);
        // Zone 35S, east of the 27E central meridian: easting past 500 km,
        // northing carrying the 10,000 km false origin less ~2,160 km.
        assert!((700_000.0..900_000.0).contains(&x), "easting {x}"); // 2.85 deg east of the 27E meridian
        assert!((7_700_000.0..7_900_000.0).contains(&y), "northing {y}");
        let (lon, lat) = utm_inverse(x, y, 35, true);
        assert!((lon - 29.85).abs() < 1e-6, "lon {lon}");
        assert!((lat + 19.5).abs() < 1e-6, "lat {lat}");
    }

    #[test]
    fn the_central_meridian_lands_on_the_false_easting() {
        let (x, _) = utm_forward(27.0, -19.5, 35, true);
        assert!((x - 500_000.0).abs() < 1.0, "easting {x}");
    }

    #[test]
    fn mercator_and_equal_area_round_trip() {
        let (x, y) = mercator_forward(29.85, -19.5);
        let (lon, lat) = mercator_inverse(x, y);
        assert!((lon - 29.85).abs() < 1e-9 && (lat + 19.5).abs() < 1e-9);
        let (x, y) = cea_forward(29.85, -19.5);
        let (lon, lat) = cea_inverse(x, y);
        assert!((lon - 29.85).abs() < 1e-9 && (lat + 19.5).abs() < 1e-9);
    }

    #[test]
    fn unsupported_crs_is_named_not_guessed() {
        assert!(to_lonlat(3395, 0.0, 0.0).is_err());
        assert!(supported(32735) && supported(6933) && !supported(3395));
    }
}

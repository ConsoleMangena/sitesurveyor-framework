//! The area of interest: where the survey is, and the grid it lands on.
//!
//! An AOI is a centre and a half-size in degrees. Everything else the client
//! shows — the bounding box, the UTM zone it is projected into, the folder the
//! layers land in — is derived here rather than configured, so two engines
//! agree on what "the same site" means.

use serde::{Deserialize, Serialize};

/// Smallest half-size the fetch contract accepts.
pub const MIN_HALF_DEG: f64 = 0.02;
/// Largest half-size a survey may cover.
pub const MAX_HALF_DEG: f64 = 0.5;

/// The default site, and the default extent: a neutral box, not a real
/// property's, so nothing about a person's address reaches a public dossier.
const DEFAULT_LAT: f64 = -19.504_874_901_943_89;
const DEFAULT_LON: f64 = 29.845_979_275_421_65;
const DEFAULT_HALF_DEG: f64 = 0.12;

/// What the client sends to move the site.
#[derive(Debug, Clone, Deserialize)]
pub struct TargetRequest {
    pub lat: f64,
    pub lon: f64,
    #[serde(default)]
    pub half_deg: Option<f64>,
    #[serde(default)]
    pub client: Option<String>,
    #[serde(default)]
    pub polygon: Option<Vec<[f64; 2]>>,
}

/// The area of interest in force.
#[derive(Debug, Clone)]
pub struct Aoi {
    pub lat: f64,
    pub lon: f64,
    pub half_deg: f64,
    pub client: String,
    pub polygon: Option<Vec<[f64; 2]>>,
}

impl Default for Aoi {
    fn default() -> Self {
        Self {
            lat: DEFAULT_LAT,
            lon: DEFAULT_LON,
            half_deg: DEFAULT_HALF_DEG,
            client: "Site Survey".to_string(),
            polygon: None,
        }
    }
}

impl Aoi {
    /// Apply a request, rejecting coordinates a survey cannot use.
    pub fn apply(&self, request: &TargetRequest) -> Result<Self, String> {
        if !request.lat.is_finite() || !(-90.0..=90.0).contains(&request.lat) {
            return Err(format!(
                "latitude {} is not between -90 and 90",
                request.lat
            ));
        }
        if !request.lon.is_finite() || !(-180.0..=180.0).contains(&request.lon) {
            return Err(format!(
                "longitude {} is not between -180 and 180",
                request.lon
            ));
        }

        let mut half_deg = request.half_deg.unwrap_or(self.half_deg);
        if !half_deg.is_finite() {
            return Err("AOI half-size must be a number".to_string());
        }
        half_deg = half_deg.clamp(MIN_HALF_DEG, MAX_HALF_DEG);

        let polygon = request
            .polygon
            .as_ref()
            .map(|ring| {
                if ring.len() < 3 {
                    return Err("a polygon AOI needs at least 3 corners".to_string());
                }
                for corner in ring {
                    if !corner[0].is_finite()
                        || !(-180.0..=180.0).contains(&corner[0])
                        || !corner[1].is_finite()
                        || !(-90.0..=90.0).contains(&corner[1])
                    {
                        return Err(format!(
                            "polygon corner [{}, {}] is not a longitude/latitude",
                            corner[0], corner[1]
                        ));
                    }
                }
                Ok(ring.to_vec())
            })
            .transpose()?;

        let client = request
            .client
            .as_ref()
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| self.client.clone());

        Ok(Self {
            lat: request.lat,
            lon: request.lon,
            half_deg,
            client,
            polygon,
        })
    }

    /// The extent the engine fetches: the drawn ring's, or the square's.
    pub fn bbox(&self) -> [f64; 4] {
        match &self.polygon {
            Some(ring) if ring.len() >= 3 => {
                let mut west = f64::INFINITY;
                let mut south = f64::INFINITY;
                let mut east = f64::NEG_INFINITY;
                let mut north = f64::NEG_INFINITY;
                for [lon, lat] in ring {
                    west = west.min(*lon);
                    east = east.max(*lon);
                    south = south.min(*lat);
                    north = north.max(*lat);
                }
                [west, south, east, north]
            }
            _ => [
                self.lon - self.half_deg,
                self.lat - self.half_deg,
                self.lon + self.half_deg,
                self.lat + self.half_deg,
            ],
        }
    }

    /// The client-facing form.
    pub fn info(&self, cell_m: f64) -> AoiInfo {
        let bbox = self.bbox();
        let utm_zone = utm_zone(self.lon);
        let epsg = utm_epsg(self.lat, self.lon);
        let vertices = self.polygon.as_ref().map(|ring| ring.len()).unwrap_or(0);
        AoiInfo {
            lat: self.lat,
            lon: self.lon,
            half_deg: self.half_deg,
            bbox_wgs84: bbox,
            slug: slug(self.lat, self.lon),
            cache_key: self.cache_key(),
            utm_zone,
            epsg,
            cell_m,
            polygon: self.polygon.clone(),
            drawn: self.polygon.is_some(),
            vertices,
            area_km2: self.area_km2(),
        }
    }

    /// A short stable key for this extent, used to name its cache folders.
    pub fn cache_key(&self) -> String {
        let mut text = format!("{:.6},{:.6},{:.4}", self.lat, self.lon, self.half_deg);
        if let Some(ring) = &self.polygon {
            for [lon, lat] in ring {
                text.push_str(&format!(";{lon:.6},{lat:.6}"));
            }
        }
        format!("{:012x}", fnv1a(text.as_bytes()))
    }

    /// Planar area of the ring, in square kilometres.
    ///
    /// The ring is projected with a cosine of latitude factor rather than a
    /// real projection: the readout is a sanity check on the drawn shape, not a
    /// survey measurement, and it must agree with what the map shows.
    pub fn area_km2(&self) -> f64 {
        let ring = match &self.polygon {
            Some(ring) if ring.len() >= 3 => ring,
            _ => return (2.0 * self.half_deg * 111.32).powi(2) * (self.lat.to_radians().cos()),
        };

        let scale_x = 111.320 * self.lat.to_radians().cos();
        let scale_y = 110.574;
        let mut sum = 0.0;
        for index in 0..ring.len() {
            let [lon_a, lat_a] = ring[index];
            let [lon_b, lat_b] = ring[(index + 1) % ring.len()];
            sum += (lon_a * scale_x) * (lat_b * scale_y) - (lon_b * scale_x) * (lat_a * scale_y);
        }
        (sum / 2.0).abs()
    }
}

/// The client's view of the AOI, field for field.
#[derive(Debug, Clone, Serialize)]
pub struct AoiInfo {
    pub lat: f64,
    pub lon: f64,
    pub half_deg: f64,
    pub bbox_wgs84: [f64; 4],
    pub slug: String,
    pub cache_key: String,
    pub utm_zone: u8,
    pub epsg: u32,
    pub cell_m: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub polygon: Option<Vec<[f64; 2]>>,
    pub drawn: bool,
    pub vertices: usize,
    pub area_km2: f64,
}

/// `19.50S_29.85E`: the name a site's folders carry.
pub fn slug(lat: f64, lon: f64) -> String {
    let ns = if lat < 0.0 { 'S' } else { 'N' };
    let ew = if lon < 0.0 { 'W' } else { 'E' };
    format!("{:.2}{}_{:.2}{}", lat.abs(), ns, lon.abs(), ew)
}

/// UTM zone number, 1..=60.
pub fn utm_zone(lon: f64) -> u8 {
    let zone = ((lon + 180.0) / 6.0).floor() as i64 + 1;
    zone.clamp(1, 60) as u8
}

/// The EPSG code of the UTM zone a point falls in: 326xx north, 327xx south.
pub fn utm_epsg(lat: f64, lon: f64) -> u32 {
    let zone = utm_zone(lon) as u32;
    if lat >= 0.0 {
        32600 + zone
    } else {
        32700 + zone
    }
}

/// FNV-1a, 64 bit. Enough for a cache key: stable across restarts and machines.
fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100_0000_01b3);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_slug_is_the_site_name_folders_carry() {
        assert_eq!(slug(-19.504_874, 29.845_979), "19.50S_29.85E");
        assert_eq!(slug(51.5, -0.12), "51.50N_0.12W");
    }

    #[test]
    fn a_zone_follows_its_meridian_and_hemisphere() {
        assert_eq!(utm_zone(29.85), 35);
        assert_eq!(utm_epsg(-19.5, 29.85), 32735);
        assert_eq!(utm_epsg(51.5, -0.12), 32630);
        assert_eq!(utm_zone(180.0), 60);
        assert_eq!(utm_zone(-180.0), 1);
    }

    #[test]
    fn a_half_size_outside_the_contract_is_clamped_not_refused() {
        let aoi = Aoi::default();
        let request = TargetRequest {
            lat: 0.0,
            lon: 0.0,
            half_deg: Some(5.0),
            client: None,
            polygon: None,
        };
        assert_eq!(aoi.apply(&request).expect("applies").half_deg, MAX_HALF_DEG);
        let tiny = TargetRequest {
            half_deg: Some(0.0001),
            ..request
        };
        assert_eq!(aoi.apply(&tiny).expect("applies").half_deg, MIN_HALF_DEG);
    }

    #[test]
    fn a_ring_sets_the_extent_and_its_area() {
        let aoi = Aoi::default();
        let square = TargetRequest {
            lat: 0.0,
            lon: 0.0,
            half_deg: Some(0.1),
            client: Some("Eineva".to_string()),
            polygon: Some(vec![[-0.1, -0.1], [0.1, -0.1], [0.1, 0.1], [-0.1, 0.1]]),
        };
        let applied = aoi.apply(&square).expect("applies");
        let info = applied.info(30.0);
        assert!(info.drawn);
        assert_eq!(info.vertices, 4);
        assert_eq!(info.bbox_wgs84, [-0.1, -0.1, 0.1, 0.1]);
        // 0.2° by 0.2° on the equator is ~495 km²: 0.2° of latitude is 22.1 km.
        assert!((info.area_km2 - 493.0).abs() < 3.0, "{}", info.area_km2);
    }

    #[test]
    fn a_cache_key_ignores_the_name_and_follows_the_extent() {
        let aoi = Aoi::default();
        let base = TargetRequest {
            lat: -19.5,
            lon: 29.8,
            half_deg: Some(0.1),
            client: Some("A".to_string()),
            polygon: None,
        };
        let renamed = TargetRequest {
            client: Some("B".to_string()),
            ..base.clone()
        };
        assert_eq!(
            aoi.apply(&base).expect("applies").cache_key(),
            aoi.apply(&renamed).expect("applies").cache_key()
        );
    }

    #[test]
    fn an_impossible_coordinate_is_a_message_not_a_guess() {
        let aoi = Aoi::default();
        let request = TargetRequest {
            lat: 120.0,
            lon: 0.0,
            half_deg: None,
            client: None,
            polygon: None,
        };
        let error = aoi.apply(&request).expect_err("rejected");
        assert!(error.contains("between -90 and 90"), "{error}");
    }
}

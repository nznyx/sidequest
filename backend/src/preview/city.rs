use super::*;
use geo::{Coord, Geometry, LineString};
use mvt_reader::{Reader, feature::Value};
use std::io::Read;

const TILES: f64 = 16384.; // OpenFreeMap's highest vector zoom is 14.
const SCALE: f64 = 5348.; // 512 * 1.5 * 2^(16.8 - 14)
const SOURCE: &str = "https://tiles.openfreemap.org/planet";
const MAX_TILE: u64 = 6 * 1024 * 1024;

#[derive(Default)]
struct Cache {
    template: String,
    expires: i64,
    tiles: std::collections::VecDeque<(String, Vec<u8>)>,
}
static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Default::default);
fn tile(client: &reqwest::blocking::Client, url: String) -> Result<Reader> {
    {
        let c = CACHE.lock().unwrap();
        if let Some((_, bytes)) = c.tiles.iter().find(|(k, _)| *k == url) {
            return Ok(Reader::new(bytes.clone())?);
        }
    }
    let mut buf = Vec::new();
    client
        .get(&url)
        .send()?
        .error_for_status()?
        .take(MAX_TILE + 1)
        .read_to_end(&mut buf)?;
    ensure!(buf.len() <= MAX_TILE as usize);
    if buf.starts_with(&[31, 139]) {
        let mut bytes = Vec::new();
        flate2::read::GzDecoder::new(&buf[..])
            .take(MAX_TILE + 1)
            .read_to_end(&mut bytes)?;
        buf = bytes;
    }
    ensure!(!buf.is_empty() && buf.len() <= MAX_TILE as usize);
    let tile = Reader::new(buf.clone())?;
    let mut c = CACHE.lock().unwrap();
    if c.tiles.len() >= 12 {
        c.tiles.pop_front();
    }
    c.tiles.push_back((url, buf));
    Ok(tile)
}

fn template(client: &reqwest::blocking::Client) -> Result<String> {
    let mut c = CACHE.lock().unwrap();
    if now() > c.expires {
        let meta: V = client.get(SOURCE).send()?.error_for_status()?.json()?;
        let path = s(&meta["tiles"][0])
            .strip_prefix("https://tiles.openfreemap.org/planet/")
            .and_then(|p| p.strip_suffix("/{z}/{x}/{y}.pbf"))
            .ok_or_else(|| anyhow::anyhow!("tile format"))?;
        ensure!(
            path.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        );
        c.template = format!("{SOURCE}/{path}/14");
        c.expires = now() + 3600000;
    }
    Ok(c.template.clone())
}

#[derive(Default)]
struct Scene {
    land: String,
    ways: String,
    buildings: Vec<(i32, String)>,
    labels: Vec<Label>,
    seen: HashSet<u64>,
}
pub(super) struct Label {
    x: f32,
    y: f32,
    name: String,
    night: bool,
}
impl Label {
    pub fn draw(self, img: &mut RgbImage) {
        let mut t = Text {
            text: &self.name,
            x: self.x,
            y: self.y,
            size: 17.,
            color: if self.night { "#fff6ec" } else { "#3b3049" },
            max: 180.,
        };
        t.x -= t.width().min(t.max) / 2.;
        for (u, v) in [(0., 1.5), (0., -1.5), (-1.5, 0.), (1.5, 0.)] {
            Text {
                x: t.x + u,
                y: t.y + v,
                color: if self.night { INK } else { WHITE },
                ..t
            }
            .draw(img);
        }
        t.draw(img)
    }
}
type Point = (f64, f64);
fn path(points: &[Point]) -> String {
    let mut p = String::new();
    for (i, (x, y)) in points.iter().enumerate() {
        write!(p, "{}{x:.1} {y:.1}", if i == 0 { 'M' } else { 'L' }).unwrap();
    }
    p
}

impl Scene {
    fn add(&mut self, reader: Reader, offset: Point, height_scale: f64, night: bool) -> Result<()> {
        let tone = |a, b| if night { b } else { a };
        let angle = 17f64.to_radians();
        let pitch = 50f64.to_radians();
        for layer in reader.get_layer_metadata()? {
            let name = layer.name.as_str();
            if !matches!(
                name,
                "landuse"
                    | "landcover"
                    | "park"
                    | "water"
                    | "waterway"
                    | "transportation"
                    | "building"
                    | "poi"
                    | "housenumber"
            ) {
                continue;
            }
            let project = |c: Coord<f32>| {
                let x = (offset.0 + c.x as f64 / layer.extent as f64) * SCALE;
                let y = (offset.1 + c.y as f64 / layer.extent as f64) * SCALE;
                let depth = x * angle.sin() + y * angle.cos();
                let scale = 1080. / (1080. - depth * pitch.sin()).max(250.);
                (
                    360. + scale * (x * angle.cos() - y * angle.sin()),
                    360. + scale * depth * pitch.cos(),
                )
            };
            for f in reader.get_features(layer.layer_index)? {
                let props = f.properties.unwrap_or_default();
                let prop = |k: &str| match props.get(k) {
                    Some(Value::String(v)) => v.as_str(),
                    _ => "",
                };
                let class = prop("class");
                if let Geometry::MultiPoint(points) = &f.geometry {
                    let label = [prop("name:ru"), prop("name"), prop("housenumber")]
                        .into_iter()
                        .find(|v| !v.is_empty())
                        .unwrap_or("");
                    if label.is_empty() || label.chars().count() > 24 {
                        continue;
                    }
                    for point in points {
                        let (x, y) = project(point.0);
                        if (85.0..635.).contains(&x)
                            && (114.0..514.).contains(&y)
                            && (x - 360.).hypot(y - 308.) > 135.
                            && self.labels.iter().all(|l| {
                                (x - l.x as f64).abs() > 174. || (y - l.y as f64).abs() > 46.
                            })
                        {
                            self.labels.push(Label {
                                x: x as f32,
                                y: y as f32,
                                name: label.to_owned(),
                                night,
                            });
                        }
                    }
                    continue;
                }
                let lines: Vec<&LineString<f32>> = match &f.geometry {
                    Geometry::Polygon(p) => vec![p.exterior()],
                    Geometry::MultiPolygon(ps) => ps.iter().map(|p| p.exterior()).collect(),
                    Geometry::LineString(l) => vec![l],
                    Geometry::MultiLineString(ls) => ls.iter().collect(),
                    _ => continue,
                };
                if name == "building" && f.id.is_some_and(|id| !self.seen.insert(id)) {
                    continue;
                }
                for line in lines {
                    let points: Vec<_> = line.0.iter().copied().map(project).collect();
                    if points.len() < 2
                        || points.iter().all(|p| p.0 < 0.)
                        || points.iter().all(|p| p.0 > 720.)
                        || points.iter().all(|p| p.1 < 0.)
                        || points.iter().all(|p| p.1 > 950.)
                    {
                        continue;
                    }
                    match name {
                        "building" => {
                            let meters = match props.get("render_height") {
                                Some(Value::Float(h)) => *h as f64,
                                Some(Value::Double(h)) => *h,
                                Some(Value::Int(h)) => *h as f64,
                                Some(Value::UInt(h)) => *h as f64,
                                _ => 5.,
                            };
                            let h = (meters * height_scale * pitch.sin()).clamp(2., 400.);
                            let mut solid = String::new();
                            for pts in points.windows(2) {
                                let [(x, y), (u, v)] = [pts[0], pts[1]];
                                if u > x {
                                    continue;
                                }
                                let fill = if y > v {
                                    tone("#b5aacd", "#32395e")
                                } else {
                                    tone("#a499bb", "#222943")
                                };
                                write!(solid,r#"<path d="M{x:.1} {y:.1}L{u:.1} {v:.1}v-{h:.1}L{x:.1} {:.1}Z" fill="{fill}" stroke="{fill}"/>"#,y-h).unwrap();
                            }
                            write!(solid,r#"<path transform="translate(0 -{h:.1})" d="{}Z" fill="{}" stroke="{}"/>"#,path(&points),tone("#d7cfea","#424b77"),tone("#bfb5d0","#383f63")).unwrap();
                            self.buildings
                                .push((points.iter().map(|p| p.1 as i32).max().unwrap(), solid));
                        }
                        "transportation" | "waterway" => {
                            let (w, color) = match class {
                                "primary" | "trunk" | "motorway" => {
                                    (26, tone("#ffbf88", "#ff84ac"))
                                }
                                "secondary" | "tertiary" => (19, tone("#fff4d8", "#918bdb")),
                                "rail" | "transit" => (4, tone("#bd9fae", "#413d68")),
                                "service" | "path" | "footway" | "track" | "pedestrian" => {
                                    (4, tone("#fffaff", "#313b5f"))
                                }
                                _ if name == "waterway" => (5, tone("#80c9e8", "#082649")),
                                _ => (11, tone("#ffffff", "#455582")),
                            };
                            write!(self.ways,r#"<path d="{}" stroke="{color}" stroke-width="{w}" fill="none" stroke-linecap="round"/>"#,path(&points)).unwrap();
                        }
                        _ => {
                            let fill = match name {
                                "water" => tone("#80c9e8", "#082649"),
                                "landuse"
                                    if !matches!(
                                        class,
                                        "grass"
                                            | "park"
                                            | "garden"
                                            | "forest"
                                            | "recreation_ground"
                                            | "cemetery"
                                    ) =>
                                {
                                    continue;
                                }
                                _ => tone("#99dcb7", "#11323d"),
                            };
                            write!(self.land, r#"<path d="{}Z" fill="{fill}"/>"#, path(&points))
                                .unwrap();
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

fn is_night(lat_rad: f64, lng_deg: f64, due: Option<chrono::DateTime<chrono::Utc>>) -> bool {
    let Some(t) = due else { return false };
    let decl =
        (23.44 * (std::f64::consts::TAU * (t.ordinal() as f64 - 81.) / 365.25).sin()).to_radians();
    let hour = (t.timestamp().rem_euclid(86400) as f64 / 240. + lng_deg - 180.).to_radians();
    lat_rad.sin() * decl.sin() + lat_rad.cos() * decl.cos() * hour.cos() < 0.
}

pub(super) fn draw(
    place: &V,
    due: Option<chrono::DateTime<chrono::Utc>>,
) -> Result<(String, Vec<Label>)> {
    let lat = num(&place["lat"]).to_radians();
    let lng = num(&place["lng"]);
    let x = (180. + lng) / 360. * TILES;
    let y = (1. - lat.tan().asinh() / std::f64::consts::PI) / 2. * TILES;
    let night = is_night(lat, lng, due);
    let client = telegram::client(Duration::from_secs(3))?;
    let base = template(&client)?;
    let mut scene = Scene::default();
    let scale = SCALE * TILES / 40_075_017. / lat.cos();
    // Inverse viewport at pitch 50°, with room for roofs rising into the frame.
    std::thread::scope(|scope| -> Result<()> {
        let mut jobs = vec![];
        for i in (x - 0.18).floor() as i32..=(x + 0.18).floor() as i32 {
            for j in (y - 0.22).floor() as i32..=(y + 0.18).floor() as i32 {
                if !(0..TILES as i32).contains(&j) {
                    continue;
                }
                let url = format!("{base}/{}/{j}.pbf", i.rem_euclid(TILES as i32));
                let c = &client;
                jobs.push((
                    (i as f64 - x, j as f64 - y),
                    scope.spawn(move || tile(c, url)),
                ));
            }
        }
        for (offset, job) in jobs {
            scene.add(
                job.join().map_err(|_| anyhow::anyhow!("tile worker"))??,
                offset,
                scale,
                night,
            )?;
        }
        Ok(())
    })?;
    let mut svg = format!(
        r#"<rect width="720" height="532" fill="{}"/>"#,
        if night { "#13172c" } else { "#e3dfeb" }
    );
    svg += &scene.land;
    svg += &scene.ways;
    scene.buildings.sort_by_key(|(y, _)| *y);
    for (_, building) in scene.buildings {
        svg += &building;
    }
    Ok((svg, scene.labels))
}

#[test]
fn lighting_uses_deadline_at_destination_or_daylight() {
    let lat = 60_f64.to_radians();
    let at = |time: &str| Some(time.parse::<chrono::DateTime<chrono::Utc>>().unwrap());
    assert!(!is_night(lat, 30., None));
    assert!(!is_night(lat, 30., at("2026-12-25T13:00:00+03:00")));
    let winter = at("2026-12-25T20:10:00+03:00");
    assert!(is_night(lat, 30., winter));
    assert!(!is_night(lat, -75., winter));
    assert!(!is_night(lat, 30., at("2026-06-25T20:10:00+03:00")));
}

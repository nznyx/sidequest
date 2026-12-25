// One 720px composition for web previews, Telegram and MCP. No browser on the server.
use super::*;
use ab_glyph::{Font, FontRef, ScaleFont, point};
use chrono::Datelike;
use image::{Rgb, RgbImage, codecs::jpeg::JpegEncoder, imageops};
use resvg::{tiny_skia, usvg};
use rusqlite::OptionalExtension;
use std::fmt::Write;

mod city;
mod floor;

static ART: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("../assets/symbols.json")).unwrap());
static COVERS: LazyLock<RgbImage> = LazyLock::new(|| {
    image::load_from_memory(include_bytes!("../../public/covers.webp"))
        .unwrap()
        .to_rgb8()
});
const INK: &str = "#141722";
const PINK: &str = "#ff83ae";
const WHITE: &str = "#fffaff";
fn num(v: &V) -> f64 {
    v.as_f64().unwrap_or_default()
}

fn icon(svg: &mut String, key: &str, x: f64, y: f64, size: f64, color: &str) {
    let source = ART["symbols"][key]
        .as_str()
        .unwrap_or_else(|| s(&ART["symbols"]["home"]));
    let sprite = source.replace("currentColor", color);
    write!(
        svg,
        r#"<g transform="translate({x} {y}) scale({})">{sprite}</g>"#,
        size / 24.
    )
    .unwrap();
}

struct Text<'a> {
    text: &'a str,
    x: f32,
    y: f32,
    size: f32,
    color: &'a str,
    max: f32,
}
impl Text<'_> {
    fn face(&self) -> impl ScaleFont<FontRef<'static>> {
        let data: &[u8] = if self.size >= 32. {
            include_bytes!("../assets/Oswald-SemiBold.ttf")
        } else {
            include_bytes!("../assets/Onest.ttf")
        };
        let font = FontRef::try_from_slice(data).unwrap();
        let size = self.size * font.height_unscaled() / font.units_per_em().unwrap();
        font.into_scaled(size)
    }
    fn width(&self) -> f32 {
        let font = self.face();
        self.text
            .chars()
            .map(|c| font.h_advance(font.glyph_id(c)))
            .sum()
    }
    fn draw(&self, img: &mut RgbImage) {
        let font = self.face();
        let color = u32::from_str_radix(&self.color[1..], 16)
            .unwrap()
            .to_be_bytes();
        let mut x = self.x;
        let clipped = self.width() > self.max;
        for c in self.text.chars() {
            let mut glyph = font.scaled_glyph(if c.is_control() { ' ' } else { c });
            if glyph.id.0 == 0 {
                continue;
            }
            let step = font.h_advance(glyph.id);
            let stop = clipped && x + step + font.h_advance(font.glyph_id('…')) > self.x + self.max;
            if stop {
                glyph = font.scaled_glyph('…')
            }
            glyph.position = point(x, self.y);
            if let Some(outline) = font.outline_glyph(glyph) {
                let origin = outline.px_bounds().min;
                outline.draw(|u, v, alpha| {
                    if let Some(pixel) = img.get_pixel_mut_checked(
                        (origin.x as i32 + u as i32) as u32,
                        (origin.y as i32 + v as i32) as u32,
                    ) {
                        for (dst, src) in pixel.0.iter_mut().zip(&color[1..]) {
                            *dst = (f32::from(*dst) * (1. - alpha) + f32::from(*src) * alpha) as u8;
                        }
                    }
                })
            }
            if stop {
                break;
            }
            x += step;
        }
    }
}

fn stamp(a: &App, due: Option<chrono::DateTime<chrono::Utc>>, together: bool) -> String {
    let Some(t) = due else {
        return "Без срока".into();
    };
    let t = t.with_timezone(&a.tz);
    let month = [
        "янв.",
        "февр.",
        "мар.",
        "апр.",
        "мая",
        "июн.",
        "июл.",
        "авг.",
        "сент.",
        "окт.",
        "нояб.",
        "дек.",
    ][t.month0() as usize];
    let tz = t.format("%:z").to_string();
    let tz = tz
        .trim_end_matches(":00")
        .replace("+0", "+")
        .replace("-0", "-");
    format!(
        "{} {} {month}, {} GMT{tz}",
        if together {
            "Встреча ·"
        } else {
            "До"
        },
        t.day(),
        t.format("%H:%M")
    )
}

fn cover(img: &mut RgbImage, svg: &mut String, kind: &str) {
    if matches!(kind, "gift" | "workout") {
        let (top, tone) = if kind == "gift" {
            ("#65374f", "#ffb1cf")
        } else {
            ("#144761", "#85e8ff")
        };
        write!(svg,r##"<defs><linearGradient id="wash" x1="0" x2="0" y1="0" y2="1"><stop stop-color="{top}"/><stop offset="1" stop-color="#1b192e"/></linearGradient></defs><rect width="720" height="532" fill="url(#wash)"/>"##).unwrap();
        icon(svg, kind, 245., 180., 230., tone);
        return;
    }
    let i = [
        "date", "walk", "food", "coffee", "shopping", "pharmacy", "parcel", "other",
    ]
    .iter()
    .position(|k| *k == kind)
    .unwrap_or(7) as u32;
    let (w, h) = (COVERS.width() / 2, COVERS.height() / 4);
    let art = imageops::crop_imm(&*COVERS, (i % 2) * w + (w - h) / 2, (i / 2) * h, h, h);
    *img = imageops::resize(&*art, 720, 720, imageops::FilterType::Triangle);
}

fn render(db: &Db, a: &App, d: &V) -> Result<Vec<u8>> {
    let mut img = RgbImage::from_pixel(720, 720, Rgb([37, 41, 51]));
    let mut svg =
        String::from(r#"<svg xmlns="http://www.w3.org/2000/svg" width="720" height="720">"#);
    let due = d["due"]
        .as_i64()
        .and_then(chrono::DateTime::from_timestamp_millis);
    let kind = s(&d["type"]);
    let inside = &d["inside"];
    let place = &d["place"];
    let mut labels = Vec::new();
    let mut where_text = s(&place["name"]).to_string();
    let mut mapped = false;
    if !place.is_null() {
        if s(&d["title"])
            .to_lowercase()
            .contains(&where_text.to_lowercase())
            && !s(&place["address"]).is_empty()
        {
            where_text = s(&place["address"]).to_string();
        }
        match metrics::observe("snapshot.map", || city::draw(place, due)) {
            Ok((map, names)) => {
                svg += &map;
                labels = names;
                mapped = true;
            }
            Err(_) => cover(&mut img, &mut svg, kind),
        }
    } else if !inside.is_null() {
        let layout = settings::layout(db, Some(n(&inside["version"])))?;
        let inside = settings::layout_target(&layout, inside)?;
        floor::draw(&mut svg, &layout["plan"], &inside)?;
        where_text = format!("{} этаж · {}", n(&inside["level"]), s(&inside["label"]));
    } else {
        cover(&mut img, &mut svg, kind);
        where_text = "Без места".into();
    }
    let when = stamp(a, due, d["together"] == true);
    let deadline = Text {
        text: &when,
        x: 85.,
        y: 64.,
        size: 28.,
        color: WHITE,
        max: 466.,
    };
    let width = (deadline.width().ceil() + 82.).min(544.);
    let warmth = d["warmth"].as_i64().unwrap_or(2).clamp(1, 3);
    let mark = if warmth == 1 { 56 } else { 74 };
    write!(svg,r#"<rect x="22" y="22" width="{width}" height="64" rx="13" fill="{INK}"/><rect x="{}" y="22" width="{}" height="64" rx="13" fill="{INK}"/>"#,658-mark,mark+40).unwrap();
    icon(&mut svg, "clock", 40., 38., 31., WHITE);
    icon(
        &mut svg,
        &format!("heart{warmth}"),
        (678 - mark) as f64,
        34.,
        39.,
        PINK,
    );
    write!(svg,r#"<rect y="532" width="720" height="188" fill="{INK}"/><rect y="532" width="720" height="4" fill="{PINK}"/>"#).unwrap();
    let x = if mapped {
        write!(svg,r#"<circle cx="360" cy="308" r="48" stroke="{INK}" stroke-width="7" fill="{PINK}"/><circle cx="360" cy="308" r="55" stroke="{WHITE}" stroke-width="3" fill="none"/><rect x="353" y="365" width="14" height="6" rx="3" fill="{INK}"/>"#).unwrap();
        icon(&mut svg, kind, 336., 284., 48., INK);
        30.
    } else {
        let symbol = if !inside.is_null() && kind == "other" {
            "home"
        } else {
            kind
        };
        icon(&mut svg, symbol, 29., 567., 48., PINK);
        96.
    };
    svg += "</svg>";
    let tree = usvg::Tree::from_str(&svg, &usvg::Options::default(), &usvg::Resolvers::default())?;
    let mut pixels = tiny_skia::Pixmap::new(720, 720).unwrap();
    for (p, c) in pixels.pixels_mut().iter_mut().zip(img.pixels()) {
        *p = tiny_skia::PremultipliedColorU8::from_rgba(c[0], c[1], c[2], 255).unwrap();
    }
    resvg::render(
        &tree,
        tiny_skia::Transform::identity(),
        &mut pixels.as_mut(),
    );
    for (p, c) in pixels.pixels().iter().zip(img.pixels_mut()) {
        *c = Rgb([p.red(), p.green(), p.blue()]);
    }
    for label in labels {
        label.draw(&mut img)
    }
    deadline.draw(&mut img);
    let max = 680. - x;
    let mut title = Text {
        text: s(&d["title"]),
        x,
        y: 606.,
        size: 40.,
        color: WHITE,
        max,
    };
    if title.width() > max {
        title.size = 32.;
    }
    title.draw(&mut img);
    Text {
        text: &where_text,
        x,
        y: 652.,
        size: 27.,
        color: if inside.is_null() {
            "#ffc3d5"
        } else {
            "#74eed5"
        },
        max,
    }
    .draw(&mut img);
    if mapped {
        Text {
            text: "OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors",
            x: 30.,
            y: 698.,
            size: 16.,
            color: "#ccc6e7",
            max: 660.,
        }
        .draw(&mut img);
    }
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, 90).encode_image(&img)?;
    Ok(jpeg)
}

// Older clients and the first native renderer used the time of capture.
// Rebuild only map JPEGs, once, on their next read.
pub fn migrate_cache(db: &Db) -> Result<()> {
    tx(db, || {
        if db.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))? == 0 {
            db.execute(
                "DELETE FROM previews WHERE mission IN
                 (SELECT id FROM missions WHERE json_extract(details, '$.place.lat') IS NOT NULL)",
                [],
            )?;
            db.pragma_update(None, "user_version", 1)?;
        }
        Ok(())
    })
}

pub fn for_web(a: &App, db: &Db, b: &V) -> Result<Vec<u8>> {
    let (id, version) = (n(&b["id"]), n(&b["version"]));
    let row = one(
        db,
        "SELECT details,status FROM missions WHERE id=? AND version=? AND status <> 'cancelled'",
        [id, version],
    )?;
    check(!row.is_null(), 409, "Миссия изменилась. Обновите список.")?;
    // Finished missions have no stored files. Render for display only.
    if row["status"] == "done" {
        return render(db, a, &parse(&row["details"])?);
    }
    load(a, db, id, version)?
        .ok_or_else(|| Fault(409, "Снимок недоступен. Обновите список.".into()).into())
}

// The notifier, the chat reply and MCP can request the same image concurrently.
// Never hold a SQLite transaction while fetching tiles. Discard stale renders.
pub fn load(a: &App, db: &Db, id: i64, version: i64) -> Result<Option<Vec<u8>>> {
    static RENDER: Mutex<()> = Mutex::new(());
    let _guard = RENDER.lock().unwrap_or_else(|e| e.into_inner());
    let row = db
        .query_row(
            "SELECT p.jpeg,m.details FROM missions m LEFT JOIN previews p ON p.mission=m.id
         WHERE m.id=? AND m.version=? AND m.finished IS NULL",
            [id, version],
            |row| Ok((row.get::<_, Option<Vec<u8>>>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?;
    let Some((bytes, details)) = row else {
        return Ok(None);
    };
    if bytes.is_some() {
        return Ok(bytes);
    }
    let Ok(bytes) = render(db, a, &serde_json::from_str(&details)?) else {
        return Ok(None);
    };
    let saved=db.execute(
        "INSERT INTO previews SELECT id,? FROM missions WHERE id=? AND version=? AND finished IS NULL",
        params![bytes,id,version])?;
    Ok((saved == 1).then_some(bytes))
}

#[test]
fn invalidate_only_old_city_images_once() -> Result<()> {
    let db = Db::open_in_memory()?;
    db.execute_batch(include_str!("../schema.sql"))?;
    db.execute_batch(
        r#"
        INSERT INTO missions(id,created,details) VALUES
          (1,0,'{"place":{"lat":60,"lng":30},"due":null}'),
          (2,0,'{"place":{"lat":60,"lng":30},"due":1800000000000}'),
          (3,0,'{"place":null,"inside":{"room":"kitchen"}}');
        INSERT INTO previews SELECT id,X'01' FROM missions;
    "#,
    )?;
    migrate_cache(&db)?;
    assert_eq!(
        rows(&db, "SELECT mission FROM previews", [])?,
        vec![json!({"mission":3})]
    );
    db.execute("INSERT INTO previews VALUES (1,X'02')", [])?;
    migrate_cache(&db)?;
    assert_eq!(
        one(
            &db,
            "SELECT hex(jpeg) AS bytes FROM previews WHERE mission=1",
            []
        )?["bytes"],
        "02"
    );
    Ok(())
}

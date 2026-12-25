// Tool calls have no browser canvas. Compose a card from the same local art as Snapshot.tsx.
use super::*;
use ab_glyph::{Font, FontRef, ScaleFont, point};
use image::{Rgb, RgbImage, codecs::jpeg::JpegEncoder, imageops};
use rusqlite::OptionalExtension;

static COVERS: LazyLock<Option<RgbImage>> = LazyLock::new(|| {
    image::load_from_memory(include_bytes!("../../public/covers.webp"))
        .ok()
        .map(|img| img.to_rgb8())
});
const INK: Rgb<u8> = Rgb([20, 23, 34]);
const PINK: Rgb<u8> = Rgb([255, 131, 174]);
const WHITE: Rgb<u8> = Rgb([255, 250, 255]);

// Keep all text within the card, including a long title with no word breaks.
fn line(img: &mut RgbImage, font: &FontRef, text: &str, y: i32, size: f32, color: Rgb<u8>) {
    let face = font.as_scaled(size);
    let mut x = 34.;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        let c = if c.is_control() { ' ' } else { c };
        let mut glyph = face.scaled_glyph(c);
        if glyph.id.0 == 0 {
            continue;
        }
        let advance = face.h_advance(glyph.id);
        let clipped =
            chars.peek().is_some() && x + advance + face.h_advance(face.glyph_id('…')) > 686.;
        if clipped {
            glyph = face.scaled_glyph('…');
        }
        glyph.position = point(x, y as f32);
        if let Some(outline) = face.outline_glyph(glyph) {
            let origin = outline.px_bounds().min;
            outline.draw(|u, v, alpha| {
                if let Some(pixel) = img.get_pixel_mut_checked(
                    (origin.x + u as f32) as u32,
                    (origin.y + v as f32) as u32,
                ) {
                    for (dst, src) in pixel.0.iter_mut().zip(color.0) {
                        *dst = (f32::from(*dst) * (1. - alpha) + f32::from(src) * alpha) as u8;
                    }
                }
            });
        }
        if clipped {
            break;
        }
        x += advance;
    }
}

fn render(a: &App, d: &V) -> Option<Vec<u8>> {
    let (index, label) = match s(&d["type"]) {
        "date" => (0, "СВИДАНИЕ"),
        "walk" => (1, "ПРОГУЛКА"),
        "workout" => (1, "ТРЕНИРОВКА"),
        "food" => (2, "ЕДА"),
        "coffee" => (3, "КОФЕ"),
        "shopping" => (4, "ПОКУПКИ"),
        "pharmacy" => (5, "АПТЕКА"),
        "parcel" => (6, "ПВЗ"),
        "gift" => (6, "ПОДАРОК"),
        _ => (7, "МИССИЯ"),
    };
    let covers = COVERS.as_ref()?;
    let font = FontRef::try_from_slice(include_bytes!("../assets/Oswald-SemiBold.ttf")).ok()?;
    let w = covers.width() / 2;
    let h = covers.height() / 4;
    let art = imageops::crop_imm(covers, index % 2 * w + w / 2 - h, index / 2 * h, h * 2, h);
    let mut img = RgbImage::from_pixel(720, 720, INK);
    imageops::replace(
        &mut img,
        &imageops::resize(&*art, 720, 360, imageops::FilterType::Triangle),
        0,
        0,
    );
    imageops::replace(&mut img, &RgbImage::from_pixel(720, 5, PINK), 0, 360);
    line(&mut img, &font, label, 418, 38., PINK);
    let title = s(&d["title"])
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let face = font.as_scaled(60.);
    let mut width = 0.;
    let mut split = 0;
    for (i, c) in title.char_indices() {
        width += face.h_advance(face.glyph_id(c));
        if width > 644. {
            if split == 0 {
                split = i
            }
            break;
        }
        if c == ' ' {
            split = i;
        }
    }
    if width > 644. {
        line(&mut img, &font, &title[..split], 480, 60., WHITE);
        line(
            &mut img,
            &font,
            title[split..].trim_start(),
            538,
            60.,
            WHITE,
        );
    } else {
        line(&mut img, &font, &title, 510, 60., WHITE);
    }
    let place = d["inside"]["label"]
        .as_str()
        .or_else(|| d["place"]["name"].as_str())
        .unwrap_or("Без места");
    line(&mut img, &font, place, 598, 43., Rgb([116, 238, 213]));
    imageops::replace(
        &mut img,
        &RgbImage::from_pixel(652, 2, Rgb([61, 63, 80])),
        34,
        628,
    );
    line(&mut img, &font, &telegram::deadline(a, d), 685, 39., WHITE);
    for i in 0..n(&d["warmth"]).clamp(1, 3) {
        for y in -18i32..=18 {
            for x in -18..=18 {
                let (u, v) = (x as f32 / 14., -y as f32 / 14.);
                if (u * u + v * v - 1.).powi(3) <= u * u * v.powi(3) {
                    img.put_pixel((668 - i * 41 + x) as u32, (674 + y) as u32, PINK);
                }
            }
        }
    }
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, 88)
        .encode_image(&img)
        .ok()?;
    Some(jpeg)
}

pub fn save(db: &Db, app: &App, id: i64) -> Result<()> {
    let d = parse(&one(db, "SELECT details FROM missions WHERE id=?", [id])?["details"])?;
    if let Some(jpeg) = render(app, &d) {
        db.execute("INSERT INTO previews VALUES(?,?)", params![id, jpeg])?;
    }
    Ok(())
}

pub fn created(db: &Db, id: i64) -> Result<Option<Vec<u8>>> {
    Ok(db.query_row(
        "SELECT p.jpeg FROM previews p JOIN missions m ON m.id=p.mission WHERE m.id=? AND m.version=1",
        [id], |row| row.get(0)
    ).optional()?)
}

pub fn load(db: &Db, id: i64) -> Result<Option<Vec<u8>>> {
    Ok(db
        .query_row("SELECT jpeg FROM previews WHERE mission=?", [id], |row| {
            row.get(0)
        })
        .optional()?)
}

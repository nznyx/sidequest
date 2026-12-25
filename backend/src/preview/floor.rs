use super::*;

type Point = (f64, f64);
struct Solid<'a> {
    ring: Vec<Point>,
    base: f64,
    top: f64,
    color: &'a str,
    selected: bool,
}
fn depth((x, y): Point) -> f64 {
    x * 24f64.to_radians().sin() + y * 24f64.to_radians().cos()
}
fn project((x, y): Point, z: f64) -> Point {
    (
        depth((-y, x)),
        depth((x, y)) * 40f64.to_radians().cos() - z * 40f64.to_radians().sin(),
    )
}
fn at((x, y): Point, (u, v): Point, t: f64) -> Point {
    (x + (u - x) * t, y + (v - y) * t)
}
fn xy(v: &V) -> Point {
    (num(&v[0]), num(&v[1]))
}

fn room_ring(room: &V) -> Vec<Point> {
    let (w, h) = (num(&room["w"]), num(&room["h"]));
    let local = if room["outline"].is_array() {
        list(&room["outline"]).iter().map(xy).collect()
    } else {
        vec![(0., 0.), (w, 0.), (w, h), (0., h)]
    };
    local
        .into_iter()
        .map(|(x, y)| (num(&room["x"]) + x, num(&room["y"]) + y))
        .collect()
}

fn beam(a: Point, b: Point, width: f64, top: f64, color: &'static str) -> Solid<'static> {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let scale = width / 2. / dx.hypot(dy).max(0.00001);
    let (x, y) = (dy * scale, -dx * scale);
    Solid {
        ring: vec![
            (a.0 + x, a.1 + y),
            (b.0 + x, b.1 + y),
            (b.0 - x, b.1 - y),
            (a.0 - x, a.1 - y),
        ],
        base: 0.18,
        top: top + 0.18,
        color,
        selected: false,
    }
}

// Split both sides of a shared wall even when only one room owns the opening.
fn walls(rooms: &[V], parts: &mut Vec<Solid>) {
    let mut edges = Vec::new();
    let mut cuts = Vec::new();
    for room in rooms {
        let ring = room_ring(room);
        for (i, &a) in ring.iter().enumerate() {
            let b = ring[(i + 1) % ring.len()];
            let len = (b.0 - a.0).hypot(b.1 - a.1);
            if len < 1e-6 {
                continue;
            }
            edges.push((a, b, len));
            for hole in list(&room["openings"])
                .iter()
                .filter(|h| n(&h["edge"]) == i as i64)
            {
                let start = num(&hole["offset"]);
                let left = at(a, b, start / len);
                let right = at(a, b, (start + num(&hole["width"])) / len);
                cuts.push((left, right));
                match s(&hole["type"]) {
                    "window" => parts.push(beam(left, right, 0.12, 0.38, "#b8bdc3")),
                    "railing" => parts.push(beam(left, right, 0.04, 0.33, "#747982")),
                    _ => {}
                }
            }
        }
    }
    for (a, b, len) in edges {
        let (x, y) = ((b.0 - a.0) / len, (b.1 - a.1) / len);
        let along = |(u, v): Point| (u - a.0) * x + (v - a.1) * y;
        let inline = |(u, v): Point| ((u - a.0) * y - (v - a.1) * x).abs() < 0.001;
        let mut spans = Vec::new();
        for &(c, d) in &cuts {
            if inline(c) && inline(d) {
                let (l, r) = (along(c), along(d));
                spans.push((l.min(r).max(0.), l.max(r).min(len)));
            }
        }
        spans.sort_by(|l, r| l.0.total_cmp(&r.0));
        let mut start = 0.;
        for (l, r) in spans.into_iter().chain([(len, len)]) {
            let end = l.min(len);
            if end > start + 0.001 {
                parts.push(beam(
                    at(a, b, start / len),
                    at(a, b, end / len),
                    0.1,
                    0.44,
                    "#41454c",
                ));
            }
            start = start.max(r);
        }
        cuts.push((a, b));
    }
}

pub(super) fn draw(svg: &mut String, plan: &V, target: &V) -> Result<()> {
    let floor = list(&plan["floors"])
        .iter()
        .find(|f| f["level"] == target["level"])
        .ok_or_else(|| Fault(400, "План этажа недоступен.".into()))?;
    let rooms = list(&floor["rooms"]);
    let mut parts = Vec::new();
    let mut marker = None;
    for room in rooms {
        let selected = room["id"] == target["room"];
        let (x, y) = (num(&room["x"]), num(&room["y"]));
        parts.push(Solid {
            ring: room_ring(room),
            base: 0.,
            top: 0.18,
            color: if selected { "#fbfcfd" } else { "#e1e3e5" },
            selected,
        });
        if selected && target["object"].is_null() {
            marker = Some((
                project((x + num(&room["w"]) / 2., y + num(&room["h"]) / 2.), 0.18),
                "home".into(),
            ));
        }
        for obj in list(&room["objects"]) {
            let (left, top) = (x + num(&obj["x"]), y + num(&obj["y"]));
            let (w, h) = (num(&obj["w"]), num(&obj["h"]));
            let base = 0.18 + num(&obj["z"]);
            let kind = s(&obj["type"]);
            let active = selected && obj["id"] == target["object"];
            let mut height = base;
            for part in list(&ART["meshes"][kind]) {
                let ring = list(&part["ring"])
                    .iter()
                    .map(|p| {
                        let (u, v) = xy(p);
                        let (u, v) = match n(&obj["rotation"]) {
                            90 => (1. - v, u),
                            180 => (1. - u, 1. - v),
                            270 => (v, 1. - u),
                            _ => (u, v),
                        };
                        (left + u * w, top + v * h)
                    })
                    .collect();
                let high = base + num(&part["top"]);
                height = height.max(high);
                parts.push(Solid {
                    ring,
                    base: base + num(&part["base"]),
                    top: high,
                    color: s(&part["color"]),
                    selected: active,
                });
            }
            if active {
                marker = Some((
                    project((left + w / 2., top + h / 2.), height),
                    format!("object-{kind}"),
                ));
            }
        }
    }
    walls(rooms, &mut parts);
    let mut left = f64::INFINITY;
    let mut right = f64::NEG_INFINITY;
    let mut top = f64::INFINITY;
    let mut bottom = f64::NEG_INFINITY;
    for part in &parts {
        for &p in &part.ring {
            let (x, y) = project(p, part.top);
            left = left.min(x);
            right = right.max(x);
            top = top.min(y);
            bottom = bottom.max(project(p, part.base).1);
        }
    }
    let span = (right - left).max(bottom - top);
    let scale = (676. / (right - left + 0.17 * span)).min(425. / (bottom - top + 0.17 * span));
    let screen = |(x, y): Point| {
        (
            360. + scale * (x - (left + right) / 2.),
            306.5 + scale * (y - (top + bottom) / 2.),
        )
    };
    parts.sort_by_cached_key(|part| {
        let d = part.ring.iter().copied().map(depth).sum::<f64>() / part.ring.len() as f64;
        (
            part.base > 0.,
            (d * 1000.) as i64,
            (part.base * 1000.) as i64,
        )
    });
    for part in parts {
        let mut face = String::new();
        for (i, &p) in part.ring.iter().enumerate() {
            let (x, y) = screen(project(p, part.top));
            let (u, v) = screen(project(part.ring[(i + 1) % part.ring.len()], part.top));
            write!(face, "{x:.2},{y:.2} ").unwrap();
            if u >= x {
                continue;
            }
            let h = (part.top - part.base) * scale * 40f64.to_radians().sin();
            let shade = if part.base == 0. {
                "#44484d"
            } else if v > y {
                "#747982"
            } else {
                "#91969d"
            };
            write!(svg,r#"<path d="M{x:.2} {y:.2}L{u:.2} {v:.2}v{h:.2}L{x:.2} {:.2}Z" fill="{shade}" stroke="{shade}" stroke-width=".4"/>"#,y+h).unwrap();
        }
        let stroke = if part.selected { WHITE } else { "none" };
        write!(
            svg,
            r#"<polygon points="{face}" fill="{}" stroke="{stroke}" stroke-width="2"/>"#,
            part.color
        )
        .unwrap();
    }
    if let Some(((x, y), key)) = marker {
        let (x, y) = screen((x, (y - span * 0.06).max(top)));
        write!(svg,r#"<circle cx="{x}" cy="{y}" r="22" fill="{INK}"/><circle cx="{x}" cy="{y}" r="25" fill="none" stroke="{WHITE}" stroke-width="3" stroke-dasharray="27 12.27"/>"#).unwrap();
        icon(svg, &key, x - 14., y - 14., 28., WHITE);
    }
    Ok(())
}

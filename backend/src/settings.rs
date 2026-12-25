use super::*;
pub fn place(p: &V) -> Result<V> {
    let mut v = json!({"name":text(&p["name"],180)?,"lat":p["lat"],"lng":p["lng"]});
    valid(
        p["lat"].as_f64().is_some_and(|x| x.abs() <= 85.05113)
            && p["lng"].as_f64().is_some_and(|x| x.abs() <= 180.),
    )?;
    if !p["address"].is_null() && p["address"] != "" {
        v["address"] = json!(text(&p["address"], 300)?)
    }
    Ok(v)
}
pub fn prefs(db: &Db, user: i64) -> Result<V> {
    let row = one(
        db,
        "SELECT * FROM notification_settings WHERE user=?",
        [user],
    )?;
    Ok(json!({"missions":row["missions"]!=0,"reminders":row["reminders"]!=0}))
}
pub fn save_prefs(db: &Db, user: i64, b: &V) -> Result<()> {
    valid(b["missions"].is_boolean() && b["reminders"].is_boolean())?;
    tx(db, || {
        let at = now();
        if b["missions"] == false {
            db.execute("UPDATE missions SET announced=? WHERE assignee=? AND finished IS NULL AND announced IS NULL",params![at,user])?;
        }
        if b["reminders"] == false || prefs(db, user)?["reminders"] == false {
            db.execute("UPDATE missions SET reminder=NULL WHERE assignee=? AND finished IS NULL AND reminder<=?",params![user,at])?;
            db.execute("UPDATE missions SET details=json_remove(details,'$.authorReminder') WHERE author=? AND finished IS NULL AND json_extract(details,'$.authorReminder')<=?",params![user,at])?;
        }
        db.execute(
            "INSERT OR REPLACE INTO notification_settings VALUES(?,?,?)",
            params![user, b["missions"] == true, b["reminders"] == true],
        )?;
        Ok(())
    })
}
pub fn favorites(db: &Db, user: i64) -> Result<V> {
    let mut f = DEFAULTS["favorites"].clone();
    for row in rows(db, "SELECT * FROM favorites WHERE owner IN (0,?)", [user])? {
        let k = if row["owner"] == 0 {
            "family"
        } else {
            "personal"
        };
        f[k] = parse(&row["favorites"])?;
        f[k]["version"] = row["version"].clone()
    }
    Ok(f)
}
pub fn save_favorites(db: &Db, user: i64, b: &V) -> Result<()> {
    let owner = match s(&b["scope"]) {
        "family" => 0,
        "personal" => user,
        _ => bail!(Fault(400, "Проверьте список.".into())),
    };
    let version = n(&b["version"]);
    valid(
        b["version"].is_i64()
            && b["points"].is_array()
            && list(&b["points"]).len() <= 150
            && b["names"].is_array()
            && list(&b["names"]).len() <= 100,
    )?;
    let mut names = vec![];
    for v in list(&b["names"]) {
        let t = text(v, 70)?;
        if !names.contains(&t) {
            names.push(t)
        }
    }
    let mut ids = HashSet::new();
    let mut points = vec![];
    for p in list(&b["points"]) {
        let id = s(&p["id"]);
        valid(
            identifier(id, 60)
                && ids.insert(id)
                && list(&DEFAULTS["categories"]).contains(&p["preset"]),
        )?;
        let mut q = place(p)?;
        q["preset"] = p["preset"].clone();
        q["id"] = json!(id);
        if let Some(c) = p.get("color") {
            valid(DEFAULTS["placeColors"].get(s(c)).is_some())?;
            q["color"] = c.clone()
        }
        points.push(q)
    }
    let mut data = json!({"names":names,"points":points});
    if let Some(g) = b.get("greenSpaces") {
        valid(g.is_boolean())?;
        if owner > 0 {
            data["greenSpaces"] = g.clone()
        }
    }
    let changed = if version == 0 {
        db.execute(
            "INSERT OR IGNORE INTO favorites VALUES(?,1,?)",
            params![owner, data.to_string()],
        )?
    } else {
        db.execute(
            "UPDATE favorites SET favorites=?,version=version+1 WHERE owner=? AND version=?",
            params![data.to_string(), owner, version],
        )?
    };
    check(changed == 1, 409, "Список изменился. Откройте его заново.")
}
pub fn places(db: &Db) -> Result<V> {
    let mut p = json!({});
    for r in rows(db, "SELECT * FROM places", [])? {
        p[s(&r["slot"])] = parse(&r["place"])?
    }
    Ok(p)
}
pub fn layout(db: &Db, version: Option<i64>) -> Result<V> {
    let mut row = one(
        db,
        "SELECT * FROM layouts WHERE ?1 IS NULL OR version=?1 ORDER BY version DESC LIMIT 1",
        [version],
    )?;
    if row.is_null() {
        return Ok(json!({"version":0,"plan":null}));
    }
    row["plan"] = parse(&row["plan"])?;
    Ok(row)
}
pub fn target(db: &Db, t: &V) -> Result<V> {
    let l = layout(db, None)?;
    check(
        !l["plan"].is_null() && l["version"] == t["version"] && !places(db)?["home"].is_null(),
        409,
        "План дома изменился.",
    )?;
    layout_target(&l, t)
}
pub fn layout_target(l: &V, t: &V) -> Result<V> {
    for f in list(&l["plan"]["floors"]) {
        if f["level"] != t["level"] {
            continue;
        }
        for r in list(&f["rooms"]) {
            if r["id"] != t["room"] {
                continue;
            }
            let mut label = s(&r["name"]).to_string();
            if !t["object"].is_null() {
                let o = list(&r["objects"])
                    .iter()
                    .find(|o| o["id"] == t["object"])
                    .ok_or_else(|| Fault(400, "Предмет не найден.".into()))?;
                label.push_str(" · ");
                label.push_str(s(&o["name"]))
            }
            return Ok(
                json!({"version":l["version"],"level":f["level"],"room":r["id"],"object":t["object"],"label":label}),
            );
        }
    }
    bail!(Fault(400, "Комната не найдена.".into()))
}
fn identifier(t: &str, max: usize) -> bool {
    !t.is_empty()
        && t.len() <= max
        && t.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}
fn number(v: &V, min: f64, max: f64) -> Result<f64> {
    v.as_f64()
        .filter(|x| *x >= min && *x <= max)
        .ok_or_else(|| Fault(400, "Проверьте размеры плана.".into()).into())
}
fn bounds(b: &V, ids: &mut HashSet<String>) -> Result<[f64; 4]> {
    let id = s(&b["id"]);
    valid(identifier(id, 48) && ids.insert(id.to_owned()))?;
    text(&b["name"], 40)?;
    Ok([
        number(&b["x"], 0., 100.)?,
        number(&b["y"], 0., 100.)?,
        number(&b["w"], 0.1, 100.)?,
        number(&b["h"], 0.1, 100.)?,
    ])
}
fn array(v: &mut V, max: usize) -> Result<&mut Vec<V>> {
    valid(v.is_array() && list(v).len() <= max)?;
    Ok(v.as_array_mut().unwrap())
}
fn normalize(p: &mut V) -> Result<()> {
    use geo::{Area, BooleanOps, Coord, LineString, Polygon, Rect, Relate, Validation};
    valid(p["schema"] == 1 && p.to_string().len() <= 120000)?;
    let height = number(&p["floorHeight"], 2., 6.)?;
    for k in ["east", "north"] {
        number(&p[k], -100., 100.)?;
    }
    number(&p["angle"], -360., 360.)?;
    let mut levels = HashSet::new();
    valid(!list(&p["floors"]).is_empty())?;
    for f in array(&mut p["floors"], 10)? {
        let level = n(&f["level"]);
        valid((1..=160).contains(&level) && levels.insert(level) && !list(&f["rooms"]).is_empty())?;
        let mut ids = HashSet::new();
        let mut polygons: Vec<Polygon<f64>> = vec![];
        let mut cuts: Vec<([f64; 2], [f64; 2])> = vec![];
        for r in array(&mut f["rooms"], 32)? {
            let [x, y, w, h] = bounds(r, &mut ids)?;
            valid(
                w >= 0.5
                    && h >= 0.5
                    && x + w <= 100.
                    && y + h <= 100.
                    && r["color"].as_i64().is_some_and(|c| (0..=8).contains(&c)),
            )?;
            let mut ring = vec![];
            if let Some(out) = r.get("outline") {
                valid((3..=48).contains(&list(out).len()))?;
                for v in list(out) {
                    valid(list(v).len() == 2)?;
                    ring.push((number(&v[0], 0., w)?, number(&v[1], 0., h)?))
                }
                valid(
                    ring.iter().any(|a| a.0 == 0.)
                        && ring.iter().any(|a| a.0 == w)
                        && ring.iter().any(|a| a.1 == 0.)
                        && ring.iter().any(|a| a.1 == h),
                )?;
            } else {
                ring = vec![(0., 0.), (w, 0.), (w, h), (0., h)]
            }
            let poly = Polygon::new(
                LineString::from(ring.iter().map(|(a, b)| (a + x, b + y)).collect::<Vec<_>>()),
                vec![],
            );
            check(
                poly.is_valid()
                    && polygons.iter().all(|a| {
                        !a.relate(&poly).is_overlaps()
                            && !a.relate(&poly).is_covers()
                            && !poly.relate(a).is_covers()
                    }),
                400,
                "Проверьте пересечения комнат.",
            )?;
            if let Some(openings) = r.get_mut("openings") {
                for o in array(openings, 32)? {
                    if o["type"] == "door" {
                        o["type"] = json!("passage")
                    }
                    valid(matches!(s(&o["type"]), "passage" | "window" | "railing"))?;
                    let i = o["edge"].as_u64().unwrap_or(u64::MAX) as usize;
                    valid(i < ring.len())?;
                    let (a, b) = ring[i];
                    let (c, d) = ring[(i + 1) % ring.len()];
                    let len = (c - a).hypot(d - b);
                    let off = number(&o["offset"], 0., len)?;
                    let size = number(&o["width"], 0.1, len + 1e-6)?;
                    valid(off + size <= len + 1e-6)?;
                    let (u, v) = ((c - a) / len, (d - b) / len);
                    let start = [a + x + u * off, b + y + v * off];
                    for (l, r) in &cuts {
                        let proj = |q: [f64; 2]| (q[0] - start[0]) * u + (q[1] - start[1]) * v;
                        let on = |q: [f64; 2]| {
                            ((q[0] - start[0]) * v - (q[1] - start[1]) * u).abs() < 1e-6
                        };
                        if on(*l) && on(*r) {
                            let (m, n) = (proj(*l), proj(*r));
                            valid(m.max(n) <= 1e-6 || m.min(n) >= size - 1e-6)?
                        }
                    }
                    cuts.push((start, [start[0] + u * size, start[1] + v * size]));
                }
            }
            for o in array(&mut r["objects"], 48)? {
                let [a, b, c, d] = bounds(o, &mut ids)?;
                valid(DEFAULTS["furniture"].get(s(&o["type"])).is_some())?;
                let rect = Rect::new(
                    Coord { x: x + a, y: y + b },
                    Coord {
                        x: x + a + c,
                        y: y + b + d,
                    },
                )
                .to_polygon();
                check(
                    rect.difference(&poly).unsigned_area() < 1e-6,
                    400,
                    "Предмет выходит за границы комнаты.",
                )?;
                if let Some(z) = o.get("z") {
                    number(z, 0., height - 0.3)?;
                }
                if let Some(rot) = o.get("rotation") {
                    valid(matches!(rot.as_i64(), Some(0 | 90 | 180 | 270)))?
                }
                if let Some(color) = o.get("finish") {
                    valid(
                        s(color).len() == 7
                            && s(color).starts_with('#')
                            && s(color)[1..].bytes().all(|c| c.is_ascii_hexdigit()),
                    )?
                }
            }
            polygons.push(poly)
        }
    }
    Ok(())
}
fn save_layout(db: &Db, b: &V) -> Result<()> {
    let mut p = b["plan"].clone();
    normalize(&mut p)?;
    let old = places(db)?;
    let v = n(&b["version"]);
    check(
        layout(db, None)?["version"] == b["version"]
            && b.get("previousHome").is_none_or(|h| *h == old["home"]),
        409,
        "План или отметка дома изменились.",
    )?;
    if let Some(h) = p.get("home") {
        db.execute(
            "INSERT OR REPLACE INTO places VALUES('home',?)",
            [place(h)?.to_string()],
        )?;
        remove(&mut p, "home");
    } else {
        valid(!old["home"].is_null())?
    }
    db.execute(
        "INSERT INTO layouts VALUES(?,?)",
        params![v + 1, p.to_string()],
    )?;
    db.execute("DELETE FROM layouts WHERE version<>? AND version NOT IN (SELECT json_extract(details,'$.inside.version') FROM missions WHERE json_extract(details,'$.inside.version') IS NOT NULL AND status<>'cancelled')",[v+1])?;
    Ok(())
}
fn replace(file: &std::path::Path, bytes: Option<&[u8]>) -> Result<()> {
    use std::io::Write;
    if let Some(data) = bytes {
        let dir = file.parent().unwrap();
        fs::create_dir_all(dir)?;
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        tmp.write_all(data)?;
        tmp.persist(file)?;
    } else if file.exists() {
        fs::remove_file(file)?
    }
    Ok(())
}
pub fn geometry(app: &App, db: &Db, user: i64, b: &V, plan: bool) -> Result<()> {
    let file = &app.geometry;
    let mut backup = None;
    let result = tx(db, || {
        if plan {
            save_layout(db, b)?
        } else {
            let slot = s(&b["slot"]);
            valid(slot == "home" || slot == format!("work{user}"))?;
            if b.get("place") == Some(&V::Null) {
                db.execute("DELETE FROM places WHERE slot=?", [slot])?;
            } else {
                db.execute(
                    "INSERT OR REPLACE INTO places VALUES(?,?)",
                    params![slot, place(&b["place"])?.to_string()],
                )?;
            }
            if slot != "home" {
                return Ok(());
            }
        }
        let mut p = layout(db, None)?["plan"].clone();
        let h = places(db)?;
        let next = if p.is_null() || h["home"].is_null() {
            None
        } else {
            p["home"] = h["home"].clone();
            Some(serde_json::to_vec_pretty(&p)?)
        };
        let old = if file.try_exists()? {
            Some(fs::read(file)?)
        } else {
            None
        };
        if old != next {
            replace(file, next.as_deref())?;
            backup = Some(old)
        }
        Ok(())
    });
    if result.is_err()
        && let Some(old) = backup
    {
        replace(file, old.as_deref())?
    }
    result
}
pub fn seed(db: &Db, app: &App) -> Result<()> {
    let demo: V = serde_json::from_str(include_str!("../demo.json"))?;
    let start = now() / 300000 * 300000;
    db.execute_batch(
        "INSERT INTO users(login,name,password) VALUES('max','Макс',''),('anya','Аня','')",
    )?;
    for p in list(&demo["places"]) {
        db.execute(
            "INSERT INTO places VALUES(?,?)",
            params![s(&p["slot"]), s(&p["place"])],
        )?;
    }
    let plan: V = serde_json::from_str(include_str!("../../server/example.json"))?;
    save_layout(db, &json!({"version":0,"plan":plan}))?;
    for mut m in list(&demo["missions"]).iter().cloned() {
        for k in ["created", "finished", "reminder"] {
            if m[k].is_i64() {
                m[k] = json!(start + n(&m[k]))
            }
        }
        if m["details"]["due"].is_i64() {
            m["details"]["due"] = json!(start + n(&m["details"]["due"]))
        }
        db.execute("INSERT INTO missions(id,author,assignee,created,finished,status,details,version,announced,reminder) VALUES(?,?,?,?,?,?,?,?,?,?)",params![m["id"],m["author"],m["assignee"],m["created"],m["finished"],s(&m["status"]),m["details"].to_string(),m["version"],start,m["reminder"]])?;
    }
    if app.geometry.try_exists()? {
        let plan: V = serde_json::from_slice(&fs::read(&app.geometry)?)?;
        valid(!plan["home"].is_null())?;
        save_layout(db, &json!({"version":1,"plan":plan}))?
    }
    Ok(())
}

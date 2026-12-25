use super::*;
pub fn current(db: &Db, b: &V) -> Result<V> {
    let row = one(db, "SELECT * FROM missions WHERE id=?", [n(&b["id"])])?;
    check(!row.is_null(), 404, "Миссия не найдена.")?;
    check(
        row["version"] == b["version"] && row["finished"].is_null(),
        409,
        "Миссия изменилась или закрыта. Обновите список.",
    )?;
    Ok(row)
}
pub fn save(db: &Db, user: i64, b: &V, edit: bool, bot: bool) -> Result<i64> {
    tx(db, || {
        let at = now();
        let row = if edit { current(db, b)? } else { V::Null };
        let prev = if edit {
            parse(&row["details"])?
        } else {
            V::Null
        };
        let author = if edit { n(&row["author"]) } else { user };
        let who = n(&b["assignee"]);
        let mut id = n(&b["id"]);
        if edit && user != author && row["assignee"] == author && who != author {
            check(one(db,"SELECT 1 FROM photos WHERE mission=?1 UNION ALL SELECT 1 FROM documents WHERE mission=?1",[id])?.is_null(),403,"У миссии есть личные вложения. Только автор может сменить исполнителя.")?
        }
        check(
            !one(db, "SELECT id FROM users WHERE id=?", [who])?.is_null(),
            400,
            "Выберите исполнителя.",
        )?;
        let together = b["together"] == true;
        valid(!together || author != who)?;
        let warmth = if b["warmth"].is_null() {
            2
        } else {
            n(&b["warmth"])
        };
        valid((1..=3).contains(&warmth) && list(&DEFAULTS["categories"]).contains(&b["type"]))?;
        let due = &b["due"];
        let lead = if bot { &b["lead"] } else { &V::Null };
        check(
            due.is_null()
                || due.is_i64()
                    && (n(due) > at || due == &prev["due"])
                    && n(due) < 8640000000000000,
            400,
            "Срок должен быть в будущем.",
        )?;
        valid(
            lead.is_null() || !due.is_null() && [5, 10, 15, 30, 60, 120, 1440].contains(&n(lead)),
        )?;
        let inside = &b["inside"];
        valid(inside.is_null() || b["place"].is_null())?;
        let target = if inside.is_null() {
            V::Null
        } else if !prev["inside"].is_null()
            && ["version", "level", "room", "object"]
                .iter()
                .all(|k| inside[*k] == prev["inside"][*k])
        {
            prev["inside"].clone()
        } else {
            settings::target(db, inside)?
        };
        let place = if b["place"].is_null() {
            V::Null
        } else {
            settings::place(&b["place"])?
        };
        valid(
            b.get("items")
                .is_none_or(|a| a.is_array() && list(a).len() <= 60),
        )?;
        let mut used = HashSet::new();
        let mut items = vec![];
        for i in list(&b["items"]) {
            let name = text(&i["name"], 120)?;
            let done = i["original"].as_u64().is_some_and(|idx| {
                let old = &prev["items"][idx as usize];
                old["name"] == name && old["done"] == true && used.insert(idx)
            });
            items.push(json!({"name":name,"optional":i["optional"]==true,"done":done}));
        }
        let note = s(&b["note"]).trim();
        valid(
            (b["note"].is_null() || b["note"].is_string()) && note.encode_utf16().count() <= 800,
        )?;
        let mut d = json!({"title":text(&b["title"],90)?,"type":b["type"],"note":note,"warmth":warmth,"items":items,"together":together,"place":place,"inside":target,"due":due,"lead":lead});
        let same = row["assignee"] == who;
        let schedule = prev["due"] == *due && prev["lead"] == *lead;
        let mut reminder = V::Null;
        if !lead.is_null() && n(due) - at >= 120000 {
            let time = n(due) - 60000 * n(lead);
            reminder = json!(if time > at {
                time
            } else {
                (n(due) + at + 1) / 2
            });
        }
        if together {
            d["authorReminder"] = if schedule && prev["together"] == true {
                prev["authorReminder"].clone()
            } else {
                reminder.clone()
            }
        }
        if same && schedule {
            reminder = row["reminder"].clone()
        }
        let notify = bot && settings::prefs(db, who)?["missions"] == true;
        let announced = if same {
            row["announced"].clone()
        } else if notify {
            V::Null
        } else {
            json!(at)
        };
        if edit {
            db.execute("UPDATE missions SET assignee=?,details=?,version=version+1,status='taken',announced=?,reminder=? WHERE id=?",params![who,d.to_string(),announced,reminder,id])?;
            if same && notify {
                db.execute(
                    "UPDATE telegram_messages SET pending=? WHERE mission=?",
                    params![n(&row["version"]) + 1, id],
                )?;
            }
            db.execute("DELETE FROM previews WHERE mission=?", [id])?;
        } else {
            db.execute("INSERT INTO missions(author,assignee,created,details,announced,reminder,status) VALUES(?,?,?,?,?,?,'taken')",params![author,who,at,d.to_string(),announced,reminder])?;
            id = db.last_insert_rowid();
            valid(
                b["documents"].is_null()
                    || b["documents"].is_array() && list(&b["documents"]).len() <= 3,
            )?;
            for doc in list(&b["documents"]) {
                document(db, id, doc)?
            }
            if !b["photo"].is_null() {
                photo(db, id, &b["photo"])?
            }
        }
        if bot && !b["preview"].is_null() {
            let buf = decode(&b["preview"], 1050000)?;
            valid(jpeg(&buf))?;
            // A legacy client may have rendered the city using its current theme.
            if place.is_null() {
                db.execute("INSERT INTO previews VALUES(?,?)", params![id, buf])?;
            }
        }
        Ok(id)
    })
}
pub fn change(db: &Db, user: i64, b: &V) -> Result<()> {
    tx(db, || {
        let row = current(db, b)?;
        let mut d = parse(&row["details"])?;
        let act = s(&b["action"]);
        check(
            if act == "cancel" {
                row["author"] == user
            } else {
                row["assignee"] == user || row["author"] == user && d["together"] == true
            },
            403,
            "Это действие недоступно.",
        )?;
        let status = match act {
            "toggle" => {
                let idx = b["index"].as_u64().unwrap_or(u64::MAX) as usize;
                valid(idx < list(&d["items"]).len())?;
                d["items"][idx]["done"] = json!(d["items"][idx]["done"] != true);
                "taken"
            }
            "finish" => {
                check(
                    list(&d["items"])
                        .iter()
                        .all(|i| i["done"] == true || i["optional"] == true),
                    400,
                    "Отметьте обязательные пункты.",
                )?;
                "done"
            }
            "cancel" => "cancelled",
            _ => {
                valid(act == "take" && row["status"] == "new")?;
                "taken"
            }
        };
        db.execute(
            "UPDATE missions SET details=?,status=?,finished=?,version=version+1 WHERE id=?",
            params![
                d.to_string(),
                status,
                (status != "taken").then(now),
                row["id"]
            ],
        )?;
        Ok(())
    })
}
fn decode(v: &V, max: usize) -> Result<Vec<u8>> {
    let t = s(v);
    check(t.len() <= max.div_ceil(3) * 4, 413, "Слишком большой файл.")?;
    let buf = STANDARD.decode(t).unwrap_or_default();
    valid(!buf.is_empty() && buf.len() <= max && STANDARD.encode(&buf) == t)?;
    Ok(buf)
}
fn jpeg(buf: &[u8]) -> bool {
    if buf.len() < 20 || !buf.starts_with(&[255, 216]) || !buf.ends_with(&[255, 217]) {
        return false;
    }
    let mut i = 2;
    while i + 10 < buf.len() && buf[i] == 255 {
        let len = u16::from_be_bytes([buf[i + 2], buf[i + 3]]) as usize;
        if matches!(buf[i + 1], 192 | 194) {
            return len >= 8 && buf[i + 5..i + 9] == [2, 208, 2, 208];
        }
        if len < 2 || buf[i + 1] == 218 {
            break;
        }
        i += len + 2
    }
    false
}
fn photo(db: &Db, id: i64, v: &V) -> Result<()> {
    if v.is_null() {
        db.execute("DELETE FROM photos WHERE mission=?", [id])?;
        return Ok(());
    }
    let b = decode(v, 2097152)?;
    let num = |i: usize| u32::from_be_bytes(b[i..i + 4].try_into().unwrap());
    valid(
        b.len() >= 57
            && b.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
            && b.ends_with(b"\0\0\0\0IEND\xaeB\x60\x82")
            && [num(16), num(20)].iter().all(|x| (1..=2048).contains(x)),
    )?;
    let mut i = 8;
    let mut pixels = false;
    while i < b.len() {
        valid(i + 12 <= b.len())?;
        let end = i + 8 + num(i) as usize;
        valid(end + 4 <= b.len() && crc32fast::hash(&b[i + 4..end]) == num(end))?;
        match &b[i + 4..i + 8] {
            b"IEND" => valid(end + 4 == b.len())?,
            b"IDAT" if end > i + 8 => pixels = true,
            _ => (),
        }
        i = end + 4;
    }
    valid(pixels)?;
    db.execute("INSERT OR REPLACE INTO photos VALUES(?,?)", params![id, b])?;
    Ok(())
}
fn document(db: &Db, id: i64, v: &V) -> Result<()> {
    let name = text(&v["name"], 120)?;
    valid(
        !name.contains(['\\', '/'])
            && !name.chars().any(|c| {
                c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
            }),
    )?;
    let buf = decode(&v["data"], 4194304)?;
    valid(
        match name
            .rsplit_once('.')
            .map(|x| x.1.to_ascii_lowercase())
            .as_deref()
        {
            Some("pdf") => buf.starts_with(b"%PDF-"),
            Some("txt") => !buf.contains(&0) && std::str::from_utf8(&buf).is_ok(),
            Some(ext @ ("docx" | "xlsx")) => {
                let prefix: &[u8] = if ext == "docx" { b"word/" } else { b"xl/" };
                buf.starts_with(b"PK\x03\x04") && buf.windows(prefix.len()).any(|x| x == prefix)
            }
            _ => false,
        },
    )?;
    db.execute(
        "INSERT INTO documents(mission,name,content) VALUES(?,?,?)",
        params![id, name, buf],
    )?;
    Ok(())
}
pub fn files(db: &Db, user: i64, b: &V, image: bool) -> Result<()> {
    tx(db, || {
        let id = n(&b["id"]);
        check(db.execute("UPDATE missions SET version=version+1 WHERE id=? AND (author=? OR assignee=?) AND version=? AND finished IS NULL",params![id,user,user,n(&b["version"])])?==1,409,"Вложение недоступно или миссия изменилась.")?;
        if image {
            valid(b.get("photo").is_some())?;
            photo(db, id, &b["photo"])
        } else if !b["add"].is_null() {
            valid(
                n(&one(
                    db,
                    "SELECT count(*) AS n FROM documents WHERE mission=?",
                    [id],
                )?["n"])
                    < 3,
            )?;
            document(db, id, &b["add"])
        } else {
            check(
                db.execute(
                    "DELETE FROM documents WHERE mission=? AND id=?",
                    params![id, n(&b["remove"])],
                )? == 1,
                404,
                "Документ не найден.",
            )
        }
    })
}
pub fn all(db: &Db, user: i64, reminders: bool) -> Result<(Vec<V>, Vec<V>)> {
    let mut out = vec![];
    let mut groups: Vec<V> = vec![];
    let mut keys = HashMap::new();
    let mut done = 0;
    for mut m in rows(db,"SELECT id,author,assignee,CASE WHEN status='new' THEN 'taken' ELSE status END AS status,created,finished,version,reminder,details,
 (SELECT json_group_array(json_object('id',d.id,'name',d.name,'size',length(d.content))) FROM documents d WHERE d.mission=missions.id) AS documents,
 EXISTS(SELECT 1 FROM photos WHERE mission=missions.id) AS photo FROM missions WHERE status<>'cancelled' ORDER BY finished IS NULL DESC,finished DESC,created DESC",[])?{
 let details=parse(&remove(&mut m,"details"))?;merge(&mut m,&details);m["documents"]=parse(&m["documents"])?;
 let ar=remove(&mut m,"authorReminder");if m["together"]==true&&m["author"]==user{m["reminder"]=ar}
 if !reminders||m["together"]!=true&&m["assignee"]!=user{m["reminder"]=V::Null}
 if m["author"]!=user&&m["assignee"]!=user{if m["photo"]==1||!list(&m["documents"]).is_empty(){m["assigneeLocked"]=json!(true)}m["photo"]=json!(false);m["documents"]=json!([])}
 if m["status"]=="done"{done+=1;if m["author"]==user{
 let p=&m["place"];let coords=["lat","lng"].map(|k|p[k].as_f64().map(|x|format!("{x:.3}")));
 let items=list(&m["items"]).iter().map(|i|json!([i["name"],i["optional"]])).collect::<Vec<_>>();
 let key=json!([m["type"],m["together"],m["title"],m["note"],m["inside"],p["name"],coords,items]).to_string().to_lowercase();
 let idx=*keys.entry(key).or_insert_with(||{groups.push(json!({"mission":m,"count":0}));groups.len()-1});
 groups[idx]["count"]=json!(n(&groups[idx]["count"])+1);}}
 if done<=100{out.push(m)}
 }
    groups.retain(|g| n(&g["count"]) > 1);
    groups.sort_by_key(|g| -n(&g["count"]));
    groups.truncate(4);
    Ok((out, groups))
}

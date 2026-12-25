use super::*;
use telegram::{client, deadline};
use tools::{SCOPES, Session};
const SYSTEM: &str = include_str!("../assistant.txt");
pub fn record(db: &Db, user: i64, update: i64, msg: &str, id: Option<i64>) -> Result<()> {
    tx(db, || {
        db.execute("INSERT INTO telegram_updates VALUES(?,?)", [update, now()])?;
        db.execute(
            "INSERT INTO telegram_replies VALUES(?,?,?,?)",
            params![update, user, msg, id],
        )?;
        Ok(())
    })
}
fn normalize(t: &str) -> String {
    t.to_lowercase()
        .replace('ё', "е")
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}
const ASK_PLACE: &str = "Куда именно? Напишите название или адрес. Можно ответить «без места».";

fn venue(word: &str) -> Option<&'static str> {
    Some(match word {
        "автошкола" | "автошколу" => "автошкола",
        "школа" | "школу" => "школа",
        "поликлиника" | "поликлинику" => "поликлиника",
        "клиника" | "клинику" => "клиника",
        "стоматология" | "стоматологию" => "стоматология",
        "больница" | "больницу" => "больница",
        "аптека" | "аптеку" => "аптека",
        "зал" => "зал",
        "спортзал" => "спортзал",
        "бассейн" => "бассейн",
        _ => return None,
    })
}

// Only short, standalone trips. Leave names, addresses, edits and compound requests intact.
fn trip_destination(text: &str) -> Option<&'static str> {
    static TRIP: LazyLock<regex::Regex> = LazyLock::new(|| {
        let when = r"(?:сегодня|завтра|послезавтра|[вк]\s+(?:[01]?[0-9]|2[0-3])(?::[0-5][0-9])?)";
        regex::Regex::new(&format!(
            r"(?ix)^(?:(?:напомни\s+)?мне\s+|я\s+)?(?:надо\s+|нужно\s+)?
            (?:{when}\s+)*в\s+([а-яё]+)(?:\s+{when})*[.!]?$"
        ))
        .unwrap()
    });
    venue(&TRIP.captures(text)?[1].to_lowercase())
}
fn directory(db: &Db, user: i64, transcript: &str) -> Result<(V, Vec<V>)> {
    let mut ctx = json!({});
    let mut targets = vec![];
    let places = settings::places(db)?;
    for u in rows(db, "SELECT id,name FROM users", [])? {
        let mine = u["id"] == user;
        ctx[if mine { "self" } else { "partner" }] = u["name"].clone();
        let p = &places[format!("work{}", u["id"])];
        if !p.is_null() {
            targets.push(
                json!({"key":if mine{"my_work"}else{"partner_work"},"name":p["name"],"place":p}),
            )
        }
    }
    if !places["home"].is_null() {
        targets.push(json!({"key":"home","name":places["home"]["name"],"place":places["home"]}));
        let l = settings::layout(db, None)?;
        for floor in list(&l["plan"]["floors"]) {
            for r in list(&floor["rooms"]) {
                let mut inside =
                    json!({"version":l["version"],"level":floor["level"],"room":r["id"]});
                targets.push(json!({"key":r["name"],"inside":inside}));
                for o in list(&r["objects"]) {
                    let action = &DEFAULTS["furniture"][s(&o["type"])][4];
                    if !action.is_null() {
                        inside["object"] = o["id"].clone();
                        targets.push(json!({"key":format!("{} · {}",s(&r["name"]),s(&o["name"])),"action":action,"kind":o["type"],"inside":inside}))
                    }
                }
            }
        }
    }
    let fav = settings::favorites(db, user)?;
    let said = format!(" {} ", normalize(transcript));
    let trips: Vec<_> = transcript.lines().filter_map(trip_destination).collect();
    for scope in ["family", "personal"] {
        for p in list(&fav[scope]["points"]) {
            let name = normalize(s(&p["name"]));
            if scope == "family"
                || !name.is_empty() && said.contains(&format!(" {name} "))
                || trips.contains(&name.as_str())
            {
                targets
                    .push(json!({"key":p["name"],"type":p["preset"],"place":settings::place(p)?}))
            }
        }
    }
    ctx["places"]=json!(targets.iter().map(|t|json!({"key":t["key"],"name":t["name"],"type":t["type"],"action":t["action"],"kind":t["kind"]})).collect::<Vec<_>>());
    Ok((ctx, targets))
}
fn schemas(sess: &Session, ctx: &V) -> Vec<V> {
    // Keep saved coordinates local. Resolve model-supplied names before tools/call.
    sess.list()
        .into_iter()
        .map(|tool| {
            let mut schema = tool["inputSchema"].clone();
            let fields = &mut schema["properties"];
            if fields.get("place").is_some() {
                for k in ["requestId", "place", "inside"] {
                    remove(fields, k);
                }
                let keys = list(&ctx["places"])
                    .iter()
                    .map(|v| s(&v["key"]))
                    .collect::<std::collections::BTreeSet<_>>();
                if keys.is_empty() {
                    remove(fields, "location");
                } else {
                    fields["location"] = json!({"type":"string","enum":keys});
                }
                fields["search"] = json!({
                    "type":"object", "additionalProperties":false,
                    "properties":{
                        "name":{"type":"string"}, "street":{"type":"string"},
                        "house":{"type":"string"}, "city":{"type":"string"}
                    }
                });
            }
            json!({"type":"function","function":{
                "name":tool["name"], "description":tool["description"], "parameters":schema
            }})
        })
        .collect()
}
fn model(messages: &[V], functions: &[V], end: i64) -> Result<V> {
    let base = env("AI_BASE_URL");
    let base = base.trim_end_matches('/');
    let key = env("AI_API_KEY");
    let router = base == "https://openrouter.ai/api/v1";
    let models = env("AI_MODEL");
    let models = if router && models.is_empty() {
        "openrouter/free"
    } else {
        &models
    };
    check(
        !key.is_empty() && !base.is_empty() && !models.is_empty(),
        400,
        "Провайдер пока не настроен.",
    )?;
    let url = Url::parse(base)?;
    ensure!(
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
    );
    let names = models.split(',').map(str::trim).collect::<Vec<_>>();
    let mut body = json!({"messages":messages,"tools":functions,"tool_choice":"auto"});
    if names.len() > 1 {
        ensure!(
            router
                && names.len() <= 3
                && names
                    .iter()
                    .all(|m| m.ends_with(":free") || *m == "openrouter/free")
        );
        body["models"] = json!(names)
    } else {
        body["model"] = json!(models)
    }
    let start = now();
    ensure!(start < end);
    let res = client(Duration::from_millis((end - start) as u64))?
        .post(format!("{base}/chat/completions"))
        .bearer_auth(key)
        .json(&body)
        .send();
    let (data, status) = match res {
        Ok(r) => {
            let code = r.status();
            let d = r.json::<V>().unwrap_or_default();
            let result = if !code.is_success() {
                format!("http_{}", code.as_u16())
            } else if !d["choices"][0]["message"].is_object() {
                "invalid_json".into()
            } else {
                "ok".into()
            };
            (d, result)
        }
        Err(e) => (
            V::Null,
            if e.is_timeout() { "timeout" } else { "error" }.into(),
        ),
    };
    metrics::record("ai.chat", &status, start, &data, router);
    ensure!(status == "ok");
    Ok(data["choices"][0]["message"].clone())
}
fn argument(a: &mut V, targets: &[V], create: bool) -> Result<()> {
    valid(
        a.is_object()
            && ["place", "inside", "requestId"]
                .iter()
                .all(|k| a.get(*k).is_none()),
    )?;
    let lead_default = a.get("lead").is_none();
    a.as_object_mut().unwrap().retain(|_, v| !v.is_null());
    if create && lead_default && !a["due"].is_null() {
        a["lead"] = json!(match s(&a["type"]) {
            "coffee" => 15,
            "shopping" | "date" => 60,
            _ => 30,
        })
    }
    for k in ["items", "addItems"] {
        if let Some(items) = a.get_mut(k).and_then(V::as_array_mut) {
            for item in items {
                if item.is_string() {
                    *item = json!({"name":item})
                }
            }
        }
    }
    let loc = remove(a, "location");
    let key = normalize(s(&loc));
    let title = normalize(s(&a["title"]));
    let note = normalize(s(&a["note"]));
    let mut found = targets
        .iter()
        .filter(|t| normalize(s(&t["key"])) == key)
        .collect::<Vec<_>>();
    if create
        && (key.is_empty() || key == "home")
        && title.contains("печат")
        && regex::Regex::new("звездочк|игрушк|объемн|3д|3d|украшени|фигурк|детал[ьи]|брелок")?
            .is_match(&title)
        && !regex::Regex::new("бумаг|документ|фото|шаблон|рисунок|картинк|копицентр|типограф|pdf")?
            .is_match(&format!("{title} {note}"))
    {
        let printers = targets
            .iter()
            .filter(|t| t["kind"] == "printer3d")
            .collect::<Vec<_>>();
        if printers.len() == 1 {
            found = printers
        }
    }
    if !key.is_empty() || !found.is_empty() {
        check(
            found.len() == 1,
            400,
            "Уточните место. В справочнике нет однозначного совпадения.",
        )?;
        let t = found[0];
        let k = if t["inside"].is_null() {
            "place"
        } else {
            "inside"
        };
        a[k] = t[k].clone()
    }
    Ok(())
}
fn clean_house(t: &str) -> String {
    t.to_lowercase()
        .replace("корпус", "к")
        .replace("корп", "к")
        .replace("литера", "")
        .replace("лит", "")
        .replace([' ', '.'], "")
}
fn street(t: &str) -> String {
    normalize(t)
        .split_whitespace()
        .filter(|w| !matches!(*w, "улица" | "проспект" | "ул" | "пр" | "кт" | "т"))
        .collect()
}
fn geo_query(q: &V, said: &str) -> Result<String> {
    let house = clean_house(s(&q["house"]));
    let street = s(&q["street"]);
    let name = if house.is_empty() { s(&q["name"]) } else { "" };
    let city = s(&q["city"]);
    let words = normalize(said);
    let parts = regex::Regex::new(r"\p{L}+|\d+")?;
    let forbidden = regex::Regex::new(
        "паспорт|парол|телефон|заказ|трек|отправлен|посылк|код|номер|секрет|пин",
    )?;
    let allowed = regex::Regex::new(r#"^[\p{L}0-9 .«»"'-]+$"#)?;
    valid(!name.is_empty() || !street.is_empty())?;
    for t in [name, street, city].into_iter().filter(|v| !v.is_empty()) {
        let norm = normalize(t);
        valid(
            t.chars().count() <= 80
                && allowed.is_match(t)
                && !forbidden.is_match(&norm)
                && t.chars().filter(char::is_ascii_digit).count() <= 4
                && t.chars().any(char::is_alphabetic)
                && parts.find_iter(&norm).count() <= 6,
        )?;
        for v in parts.find_iter(&norm) {
            let w = v.as_str();
            if matches!(w, "проспект" | "улица" | "пр" | "кт" | "т" | "ул") {
                continue;
            }
            let len = w.chars().count();
            let stem = w
                .chars()
                .take(if len > 5 { len - 2 } else { len })
                .collect::<String>();
            valid(parts.find_iter(&words).any(|x| {
                let v = x.as_str();
                v == w
                    || stem.chars().count() >= 3
                        && v.starts_with(&stem)
                        && v.chars().count() <= len + 3
                    || matches!(
                        (w, v),
                        ("ozon", "озон" | "озоне")
                            | ("сдэк", "сдеке" | "сдек" | "cdek")
                            | ("wildberries", "вб" | "wb")
                    )
            }))?
        }
    }
    if !house.is_empty() {
        valid(
            !street.is_empty()
                && regex::Regex::new(r"^\d{1,4}(/\d{1,4})?([кс]\d{1,3})?[а-я]?$")?.is_match(&house),
        )?;
        for t in parts
            .find_iter(&house)
            .filter(|m| m.as_str().starts_with(char::is_numeric))
        {
            valid(parts.find_iter(&words).any(|w| w.as_str() == t.as_str()))?
        }
    }
    Ok([name, street, &house.replace('к', " к"), city]
        .into_iter()
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join(" "))
}
fn locate(q: &V, said: &str, home: &V) -> Result<(Vec<V>, bool)> {
    let query = geo_query(q, said)?;
    let mut url = Url::parse("https://photon.komoot.io/api/?lang=default&limit=12")?;
    url.query_pairs_mut().append_pair("q", &query);
    if let (Some(lat), Some(lng)) = (home["lat"].as_f64(), home["lng"].as_f64()) {
        url.query_pairs_mut()
            .append_pair("lat", &format!("{lat:.1}"))
            .append_pair("lon", &format!("{lng:.1}"));
    }
    let data: V = client(Duration::from_secs(8))?
        .get(url)
        .send()?
        .error_for_status()?
        .json()?;
    let mut options = vec![];
    let mut exact = vec![];
    let mut buildings = vec![];
    let mut seen = HashSet::new();
    for f in list(&data["features"]) {
        let p = &f["properties"];
        let coords = &f["geometry"]["coordinates"];
        let road = s(&p["street"]);
        let no = s(&p["housenumber"]);
        let city = s(&p["city"]);
        let name = s(&p["name"]);
        let requested = clean_house(s(&q["house"]));
        if f["geometry"]["type"] != "Point"
            || !s(&q["city"]).is_empty() && normalize(city) != normalize(s(&q["city"]))
            || !s(&q["street"]).is_empty() && street(road) != street(s(&q["street"]))
            || requested.is_empty()
                && !s(&q["name"]).is_empty()
                && normalize(name) != normalize(s(&q["name"]))
            || !requested.is_empty()
                && no.split(|c: char| !c.is_numeric()).next()
                    != requested.split(|c: char| !c.is_numeric()).next()
        {
            continue;
        }
        let address = format!("{road} {no}, {city}")
            .trim_matches([' ', ','])
            .to_string();
        let label = if !requested.is_empty() || name.is_empty() {
            &address
        } else {
            name
        };
        let Ok(place) = settings::place(
            &json!({"name":label,"address":address,"lat":coords[1],"lng":coords[0]}),
        ) else {
            continue;
        };
        if !seen.insert(coords.to_string()) {
            continue;
        }
        let near = home["lat"]
            .as_f64()
            .zip(home["lng"].as_f64())
            .is_some_and(|(lat, lon)| {
                (coords[1].as_f64().unwrap() - lat)
                    .hypot((coords[0].as_f64().unwrap() - lon) * lat.to_radians().cos())
                    < 0.4
            });
        if !requested.is_empty()
            && (!s(&q["city"]).is_empty() || near)
            && requested == clean_house(no)
        {
            exact.push(place.clone());
            if matches!(s(&p["osm_key"]), "building" | "place") {
                buildings.push(place.clone())
            }
        }
        options.push(place)
    }
    if buildings.len() == 1 {
        return Ok((buildings, true));
    }
    if exact.len() == 1 {
        return Ok((exact, true));
    }
    options.truncate(5);
    Ok((options, false))
}
pub fn turn(a: &App, db: &Db, user: i64, chat: i64, msg: &V, update: i64) -> Result<()> {
    turn_with(a, db, user, chat, msg, update, model)
}
fn turn_with(
    a: &App,
    db: &Db,
    user: i64,
    chat: i64,
    msg: &V,
    update: i64,
    mut ask: impl FnMut(&[V], &[V], i64) -> Result<V>,
) -> Result<()> {
    let scope = SCOPES.join(" ");
    let sess = Session {
        app: a,
        db,
        user,
        client: "telegram",
        scope: &scope,
    };
    let end = now() + 300000;
    let text = s(&msg["text"]).trim();
    let reply = &msg["reply_to_message"];
    let linked = || {
        check(
            one(db, "SELECT id FROM users WHERE telegram=?", [chat])?["id"] == user,
            409,
            "Привязка Telegram изменилась.",
        )
    };
    let finish = |message: &str, id: Option<i64>| {
        tx(db, || {
            linked()?;
            db.execute("DELETE FROM telegram_dialogs WHERE user=?", [user])?;
            record(db, user, update, message, id)
        })
    };
    if matches!(
        normalize(text).as_str(),
        "cancel" | "отмена" | "отменить" | "передумал" | "передумала"
    ) {
        return finish("Диалог завершён. Ничего не изменено.", None);
    }
    let old = one(
        db,
        "SELECT turns FROM telegram_dialogs WHERE user=? AND expires>?",
        [user, now()],
    )?;
    let mut turns = if old.is_null() {
        vec![]
    } else {
        list(&parse(&old["turns"])?).to_vec()
    };
    let mut refs = vec![];
    let mut pending = V::Null;
    if let Some(t) = turns.last_mut() {
        refs = list(&remove(t, "refs")).to_vec();
        pending = remove(t, "pending");
        remove(t, "lookup");
    }
    if !reply.is_null()
        && reply["chat"]["id"] == chat
        && reply["from"]["is_bot"] == true
        && reply["forward_origin"].is_null()
        && reply["via_bot"].is_null()
    {
        let direct = rows(
            db,
            "SELECT id,version FROM missions WHERE finished IS NULL AND id IN(SELECT mission FROM telegram_messages WHERE chat=?1 AND message_id=?2 UNION SELECT mission FROM telegram_actions WHERE chat=?1 AND message_id=?2)",
            params![chat, reply["message_id"]],
        )?;
        if direct.len() == 1 {
            refs = direct;
            turns.clear();
            pending = V::Null
        } else if s(&reply["reply_markup"]["inline_keyboard"][0][0]["web_app"]["url"])
            .contains("?mission=")
        {
            return finish("Не удалось связать ответ с активной миссией.", None);
        }
    }
    turns.push(json!({"role":"user","content":text}));
    if turns.len() > 15 {
        return finish("Диалог слишком длинный. Начните заново.", None);
    }
    let question = |t: &str, refs: &[V], pending: &V| {
        tx(db, || {
            linked()?;
            let mut history = turns.clone();
            history.push(json!({"role":"assistant","content":t,"refs":refs,"pending":pending}));
            db.execute(
                "INSERT OR REPLACE INTO telegram_dialogs VALUES(?,?,?)",
                params![user, json!(history).to_string(), now() + 900000],
            )?;
            record(db, user, update, t, None)
        })
    };
    let choice = if normalize(text) == "да" && list(&pending["options"]).len() == 1 {
        Some(0)
    } else {
        text.trim_end_matches(['.', '!'])
            .parse::<usize>()
            .ok()
            .and_then(|i| i.checked_sub(1))
    };
    if refs.len() > 1
        && let Some(i) = choice
    {
        if i >= refs.len() {
            return question("Укажите номер из списка.", &refs, &V::Null);
        }
        refs = vec![refs[i].clone()]
    }
    let transcript = turns
        .iter()
        .filter(|t| t["role"] == "user")
        .map(|t| s(&t["content"]))
        .collect::<Vec<_>>()
        .join("\n");
    let (ctx, targets) = directory(db, user, &transcript)?;
    if turns.len() == 1
        && reply.is_null()
        && let Some(place) = trip_destination(text)
        && targets
            .iter()
            .filter(|t| {
                normalize(s(&t["place"]["name"]))
                    .split_whitespace()
                    .any(|w| venue(w) == Some(place))
            })
            .count()
            != 1
    {
        return question(ASK_PLACE, &refs, &json!({"askPlace":true}));
    }
    let functions = schemas(&sess, &ctx);
    let mut messages = vec![
        json!({"role":"system","content":format!("{SYSTEM}\nСейчас {}. Справочник {}",chrono::Utc::now().with_timezone(&a.tz).format("%A %Y-%m-%dT%H:%M:%S%:z"),ctx)}),
    ];
    messages.extend(turns.clone());
    let mut chosen = None;
    let without_place = normalize(text) == "без места";
    let mut calls = if without_place && pending["calls"].is_array() {
        let mut c = list(&pending["calls"]).to_vec();
        let idx = n(&pending["index"]) as usize;
        valid(idx < c.len())?;
        remove(&mut c[idx]["args"], "search");
        remove(&mut c[idx]["args"], "location");
        c
    } else if let Some(i) = choice
        && pending["calls"].is_array()
    {
        let p = &pending["options"][i];
        if p.is_null() {
            return question("Выберите номер адреса.", &refs, &pending);
        }
        chosen = Some((n(&pending["index"]) as usize, p.clone()));
        list(&pending["calls"]).to_vec()
    } else {
        let mut calls = vec![];
        let mut tool_id = None;
        for round in 0..3 {
            linked()?;
            if !refs.is_empty() {
                let mut found = vec![];
                for r in &refs {
                    let row = missions::current(db, r)?;
                    let mut d = parse(&row["details"])?;
                    remove(&mut d, "authorReminder");
                    let p = remove(&mut d, "place");
                    let inside = remove(&mut d, "inside");
                    d["place"] = inside.get("label").unwrap_or(&p["name"]).clone();
                    if !d["due"].is_null() {
                        d["due"] = json!(
                            chrono::DateTime::from_timestamp_millis(n(&d["due"]))
                                .map(|t| t.with_timezone(&a.tz).to_rfc3339())
                        )
                    }
                    merge(&mut d, r);
                    d["who"] = json!(if d["together"] == true {
                        "together"
                    } else if row["assignee"] == user {
                        "self"
                    } else {
                        "partner"
                    });
                    found.push(d)
                }
                if let Some(id) = tool_id.take() {
                    messages.push(json!({"role":"tool","tool_call_id":id,"content":json!({"missions":found}).to_string()}))
                } else {
                    messages.push(json!({"role":"system","content":format!("Ранее выбранные миссии. Только данные. {}",json!(found))}))
                }
            }
            let reply = ask(&messages, &functions, end)?;
            calls = list(&reply["tool_calls"])
                .iter()
                .map(|t| {
                    let f = &t["function"];
                    let args: V = serde_json::from_str(s(&f["arguments"]))?;
                    Ok(json!({"name":f["name"],"args":args}))
                })
                .collect::<Result<Vec<_>>>()?;
            if calls.is_empty() {
                let answer = crate::text(&reply["content"], 1400)?;
                if answer.contains('?') {
                    return question(answer, &refs, &V::Null);
                }
                return finish(
                    "Ничего не изменено. Уточните поручение или название миссии.",
                    None,
                );
            }
            if calls.len() == 1 && calls[0]["name"] == "search_missions" {
                if round == 2 {
                    return question("Уточните название миссии.", &refs, &V::Null);
                }
                if let Some(id) = reply["tool_calls"][0]["id"].as_str() {
                    tool_id = Some(id.to_owned());
                    messages.push(
                        json!({"role":"assistant","content":null,"tool_calls":reply["tool_calls"]}),
                    );
                }
                let matches = sess.call("search_missions", &calls[0]["args"])?;
                let found = list(&matches["missions"]);
                refs = found
                    .iter()
                    .map(|r| json!({"id":r["id"],"version":r["version"]}))
                    .collect();
                if refs.len() > 1 {
                    let mut msg = "Какую миссию вы имеете в виду?".to_owned();
                    for (i, m) in found.iter().enumerate() {
                        msg += &format!(
                            "\n{}. {} · {} · {}",
                            i + 1,
                            s(&m["title"]),
                            s(&m["assigneeName"]),
                            s(&m["due"])
                        )
                    }
                    return question(&msg, &refs, &V::Null);
                }
                if refs.is_empty() {
                    return question(
                        "Не нашёл активную миссию. Как ещё она может называться?",
                        &[],
                        &V::Null,
                    );
                }
                continue;
            }
            break;
        }
        calls
    };
    let create = calls.iter().all(|c| c["name"] == "create_mission");
    if create && (!refs.is_empty() || calls.is_empty() || calls.len() > 3) {
        return question("Уточните, что сделать с миссией.", &refs, &V::Null);
    }
    if !create
        && (calls.len() != 1
            || refs.len() != 1
            || !matches!(s(&calls[0]["name"]), "edit_mission" | "finish_mission")
            || calls[0]["args"]["id"] != refs[0]["id"]
            || calls[0]["args"]["version"] != refs[0]["version"])
    {
        return question(
            "С какой миссией выполнить действие? Уточните название.",
            &refs,
            &V::Null,
        );
    }
    let original = calls.clone();
    for (i, c) in calls.iter_mut().enumerate() {
        let arg = &mut c["args"];
        if create && arg["who"].is_null() {
            return question("Кто выполнит поручение?", &refs, &V::Null);
        }
        let mut search = remove(arg, "search");
        if without_place && pending["askPlace"] == true && create && original.len() == 1 {
            remove(arg, "location");
            search = V::Null;
        }
        if !search.is_null() {
            remove(arg, "location");
        }
        argument(arg, &targets, create)?;
        if !search.is_null() {
            let p = if let Some((idx, p)) = &chosen
                && i == *idx
            {
                p.clone()
            } else if s(&search["street"]).is_empty()
                && s(&search["house"]).is_empty()
                && venue(&normalize(s(&search["name"]))).is_some()
                && !normalize(&transcript)
                    .split_whitespace()
                    .any(|w| w.starts_with("ближайш") || w == "рядом")
            {
                return question(ASK_PLACE, &refs, &json!({"calls":original,"index":i}));
            } else {
                let (opts, exact) = metrics::observe("photon.search", || {
                    locate(&search, &transcript, &settings::places(db)?["home"])
                })
                .unwrap_or_default();
                if !exact {
                    let mut t = "Уточните адрес или выберите вариант.".to_string();
                    for (j, v) in opts.iter().enumerate().filter(|(_, v)| !v.is_null()) {
                        t += &format!("\n{}. {} {}", j + 1, s(&v["name"]), s(&v["address"]))
                    }
                    return question(
                        &t,
                        &refs,
                        &json!({"options":opts,"calls":original,"index":i}),
                    );
                }
                opts[0].clone()
            };
            arg["place"] = p;
        }
    }
    tx(db, || {
        linked()?;
        let mut cards = Vec::new();
        for c in &calls {
            let name = s(&c["name"]);
            let result = sess.call(name, &c["args"])?;
            let id = n(&result["id"]);

            let row = one(
                db,
                "SELECT m.details,u.name FROM missions m JOIN users u ON u.id=m.assignee WHERE m.id=?",
                [id],
            )?;
            let d = parse(&row["details"])?;
            let place = d["inside"]["label"]
                .as_str()
                .unwrap_or(s(&d["place"]["name"]));
            let who = if d["together"] == true {
                "Вместе"
            } else {
                s(&row["name"])
            };
            cards.push((
                id,
                format!(
                    "{}\n{}\n{} · {}\n{}",
                    match name {
                        "create_mission" => "Миссия создана",
                        "edit_mission" => "Миссия изменена",
                        _ => "Миссия выполнена",
                    },
                    s(&d["title"]),
                    who,
                    deadline(a, &d),
                    place
                )
                .trim()
                .to_string(),
            ))
        }
        let (id, text) = &cards[0];
        finish(text, Some(*id))?;
        if create {
            for (mission, caption) in cards {
                // A chat receipt already notifies the sender. Keep partner announcements queued.
                db.execute(
                    "UPDATE missions SET announced=? WHERE id=? AND assignee=? AND announced IS NULL",
                    params![now(), mission, user],
                )?;
                db.execute(
                    "INSERT INTO telegram_reply_cards VALUES(?,?,?)",
                    params![update, mission, caption],
                )?;
            }
        }
        Ok(())
    })
}
// Smoke test the configured provider using an isolated, synthetic conversation.
pub fn check_provider(a: &App) -> Result<()> {
    let db = Db::open_in_memory()?;
    db.execute_batch(include_str!("../schema.sql"))?;
    db.execute_batch("INSERT INTO users(login,name,password,telegram) VALUES('one','Саша','',77),('two','Катя','',88)")?;
    missions::save(
        &db,
        1,
        &json!({"title":"Забрать тестовый заказ 789123","assignee":1,"type":"parcel","due":4070937600000i64}),
        false,
        true,
    )?;
    turn(
        a,
        &db,
        1,
        77,
        &json!({"text":"Перенеси существующую миссию про заказ 789123 на 5 января 2099 в 19:00 по Москве."}),
        1,
    )?;
    let row = one(
        &db,
        "SELECT count(*) n,max(version) version,json_extract(details,'$.due') due FROM missions",
        [],
    )?;
    ensure!(
        row["n"] == 1
            && row["version"] == 2
            && row["due"]
                == chrono::DateTime::parse_from_rfc3339("2099-01-05T19:00:00+03:00")?
                    .timestamp_millis(),
        "Тестовый перенос не подтверждён"
    );
    println!("OK: OpenRouter, search_missions, edit_mission, SQLite");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (tempfile::TempDir, App, Db) {
        let tmp = tempfile::tempdir().unwrap();
        let a = App {
            file: tmp.path().join("test.db"),
            geometry: tmp.path().join("home.json"),
            public: "https://missions.example.org".into(),
            token: "test".into(),
            demo: false,
            tz: chrono_tz::Europe::Moscow,
            pending: Default::default(),
            dialogs: Default::default(),
            rates: Default::default(),
        };
        let db = a.db().unwrap();
        db.execute_batch(include_str!("../schema.sql")).unwrap();
        db.execute_batch("INSERT INTO users(login,name,password,telegram) VALUES('one','Саша','',77),('two','Катя','',88)").unwrap();
        (tmp, a, db)
    }
    fn call(name: &str, args: V) -> V {
        json!({"id":"call1","type":"function","function":{"name":name,"arguments":args.to_string()}})
    }
    fn response(c: V) -> V {
        json!({"role":"assistant","content":null,"tool_calls":[c]})
    }
    #[test]
    fn ambiguous_destination_asks_before_waiting_for_provider() -> Result<()> {
        let (_dir, a, db) = fixture();
        turn_with(
            &a,
            &db,
            1,
            77,
            &json!({"text":"Мне завтра в автошколу в 18"}),
            10,
            |_, _, _| panic!("waiting for the model before asking which school"),
        )?;
        let reply = one(&db, "SELECT text FROM telegram_replies WHERE id=10", [])?;
        assert!(s(&reply["text"]).contains("адрес"));
        assert!(one(&db, "SELECT id FROM missions", [])?.is_null());
        turn_with(
            &a,
            &db,
            1,
            77,
            &json!({"text":"без места"}),
            11,
            |messages, _, _| {
                assert_eq!(messages[1]["content"], "Мне завтра в автошколу в 18");
                assert_eq!(messages[2]["content"], reply["text"]);
                assert_eq!(messages[3]["content"], "без места");
                Ok(response(call(
                    "create_mission",
                    json!({"who":"self","title":"Поехать в автошколу","due":"2098-01-02T18:00:00+03:00","search":{"name":"Автошкола"}}),
                )))
            },
        )?;
        let m = one(&db, "SELECT assignee,details FROM missions", [])?;
        assert_eq!(m["assignee"], 1);
        let d = parse(&m["details"])?;
        assert!(d["place"].is_null());
        assert_eq!(
            d["due"],
            chrono::DateTime::parse_from_rfc3339("2098-01-02T18:00:00+03:00")?.timestamp_millis()
        );
        assert!(one(&db, "SELECT user FROM telegram_dialogs", [])?.is_null());
        Ok(())
    }

    #[test]
    fn trip_destination_keeps_specific_places_and_other_intents() -> Result<()> {
        assert_eq!(
            trip_destination("Завтра к 09:30 в поликлинику"),
            Some("поликлиника")
        );
        for text in [
            "Мне в автошколу № 5",
            "В школу на Лесной 8 в 19",
            "Перенеси автошколу на 19",
            "Мне в автошколу и в бассейн",
            "Мне сегодня в офис в 19",
        ] {
            assert_eq!(trip_destination(text), None, "{text}");
        }
        let (_dir, a, db) = fixture();
        db.execute(
            "INSERT INTO favorites VALUES (1,1,?)",
            [json!({"points":[{"name":"Автошкола","lat":56,"lng":37}]}).to_string()],
        )?;
        turn_with(
            &a,
            &db,
            1,
            77,
            &json!({"text":"Мне завтра в автошколу в 18"}),
            10,
            |_, tools, _| {
                assert!(json!(tools).to_string().contains("Автошкола"));
                Ok(response(call(
                    "create_mission",
                    json!({"who":"self","title":"В автошколу","location":"Автошкола"}),
                )))
            },
        )?;
        let d = parse(&one(&db, "SELECT details FROM missions", [])?["details"])?;
        assert_eq!(d["place"]["name"], "Автошкола");
        Ok(())
    }

    #[test]
    fn generic_search_asks_before_geocoding_and_keeps_pending_call() -> Result<()> {
        let (_dir, a, db) = fixture();
        turn_with(
            &a,
            &db,
            1,
            77,
            &json!({"text":"Запиши мне приём в клинике"}),
            10,
            |_, _, _| {
                Ok(response(call(
                    "create_mission",
                    json!({"who":"self","title":"Приём","search":{"name":"Клиника"}}),
                )))
            },
        )?;
        assert_eq!(
            one(&db, "SELECT text FROM telegram_replies", [])?["text"],
            ASK_PLACE
        );
        assert!(one(&db, "SELECT id FROM missions", [])?.is_null());
        turn_with(
            &a,
            &db,
            1,
            77,
            &json!({"text":"без места"}),
            11,
            |_, _, _| panic!("already parsed"),
        )?;
        assert_eq!(one(&db, "SELECT count(*) n FROM missions", [])?["n"], 1);
        Ok(())
    }

    #[test]
    fn telegram_mcp_roundtrip() -> Result<()> {
        let (_dir, a, db) = fixture();
        let scope = SCOPES.join(" ");
        let session = Session {
            app: &a,
            db: &db,
            user: 1,
            scope: &scope,
            client: "test",
        };
        let first = call(
            "create_mission",
            json!({"who":"self","title":"Забрать заказ 632","items":[{"name":"Хлеб"}],"due":"2098-01-02T18:00:00+03:00"}),
        );
        turn_with(
            &a,
            &db,
            1,
            77,
            &json!({"text":"Я заберу заказ 632"}),
            11,
            |_, functions, _| {
                assert_eq!(
                    functions
                        .iter()
                        .map(|t| &t["function"]["name"])
                        .collect::<Vec<_>>(),
                    session
                        .list()
                        .iter()
                        .map(|t| &t["name"])
                        .collect::<Vec<_>>()
                );
                Ok(response(first.clone()))
            },
        )?;
        let m = session.call("search_missions", &json!({"query":"632"}))?["missions"][0].clone();
        assert_eq!(m["lead"], 30);
        missions::change(
            &db,
            1,
            &json!({"id":m["id"],"version":1,"action":"toggle","index":0}),
        )?;
        let mut round = 0;
        turn_with(
            &a,
            &db,
            1,
            77,
            &json!({"text":"Перенеси заказ 632 на 19:00"}),
            12,
            |messages, _, _| {
                round += 1;
                if round == 1 {
                    return Ok(response(call("search_missions", json!({"query":"632"}))));
                }
                let last = messages.last().unwrap();
                assert_eq!(last["role"], "tool");
                let found = parse(&last["content"])?;
                let matched = &found["missions"][0];
                Ok(response(call(
                    "edit_mission",
                    json!({"id":matched["id"],"version":matched["version"],"due":"2098-01-02T19:00:00+03:00","addItems":[{"name":"Кофе","optional":true}]}),
                )))
            },
        )?;
        let edited =
            session.call("search_missions", &json!({"query":"632"}))?["missions"][0].clone();
        assert_eq!(edited["due"], "2098-01-02T16:00:00+00:00");
        assert_eq!(edited["items"][0]["done"], true);
        assert_eq!(edited["items"][1]["name"], "Кофе");
        let finish = json!({"id":m["id"],"version":3});
        let other = Session { user: 2, ..session };
        assert!(other.call("finish_mission", &finish).is_err());
        session.call("finish_mission", &finish)?;
        assert!(session.call("finish_mission", &finish).is_err());
        assert_eq!(one(&db, "SELECT count(*) n FROM missions", [])?["n"], 1);
        Ok(())
    }
    #[test]
    fn chat_batch_notifies_each_recipient_once() -> Result<()> {
        let (_dir, a, db) = fixture();
        let create = |who, title| {
            call(
                "create_mission",
                json!({"who":who,"title":title,"type":"gift"}),
            )
        };
        let calls = [
            create("self", "Первое"),
            create("partner", "Второе"),
            create("self", "Третье"),
        ];
        turn_with(
            &a,
            &db,
            1,
            77,
            &json!({"text":"Три задания"}),
            10,
            |_, _, _| Ok(json!({"tool_calls":calls})),
        )?;
        let receipt = one(&db, "SELECT * FROM telegram_replies WHERE id=10", [])?;
        // The notifier can run between commit and delivery of the chat response.
        let mut partner = vec![];
        let mut send = |method: &str, b: V, photo: Option<Vec<u8>>| {
            assert_eq!(method, "sendPhoto");
            assert_eq!(b["chat_id"], 88);
            assert!(s(&b["caption"]).contains("Второе"));
            partner.push(photo.unwrap());
            Ok(json!({"message_id":50,"photo":[]}))
        };
        telegram::notify_with(&a, &mut send)?;
        let mut replies = vec![];
        telegram::deliver(&a, &db, 77, &receipt, 0, |method, b, photo| {
            assert_eq!(method, "sendPhoto");
            assert_eq!(b["chat_id"], 77);
            let i = replies.len();
            assert!(s(&b["caption"]).contains(["Первое", "Второе", "Третье"][i]));
            let keyboard = &b["reply_markup"]["inline_keyboard"];
            assert!(s(&keyboard[0][0]["web_app"]["url"]).ends_with(&format!("mission={}", i + 1)));
            assert_eq!(keyboard[1].is_null(), i == 1);
            replies.push(photo.unwrap());
            Ok(json!({"message_id":60+i,"photo":[]}))
        })?;
        telegram::notify_with(&a, &mut send)?;
        assert_eq!(replies.len(), 3);
        assert_eq!(partner.len(), 1);
        assert_eq!(partner[0], replies[1]);
        assert_eq!(rows(&db, "SELECT * FROM telegram_messages", [])?.len(), 3);
        Ok(())
    }

    #[test]
    fn self_announcements_from_web_and_mcp_respect_preferences() -> Result<()> {
        let (_dir, a, db) = fixture();
        let web = json!({"type":"gift","assignee":1,"title":"Из приложения"});
        let id = missions::save(&db, 1, &web, false, true)?;
        let image = preview::for_web(&a, &db, &json!({"id":id,"version":1}))?;
        let session = Session {
            db: &db,
            app: &a,
            client: "test",
            scope: "missions:create",
            user: 1,
        };
        let mcp = json!({"type":"gift","title":"От агента","who":"self","requestId":"create-once"});
        for _ in 0..2 {
            session.call("create_mission", &mcp)?;
        }
        let mut sent = vec![];
        for _ in 0..3 {
            telegram::notify_with(&a, &mut |method, b, photo| {
                assert_eq!(method, "sendPhoto");
                assert_eq!(b["chat_id"], 77);
                let bytes = photo.unwrap();
                assert!(bytes.len() > 10000);
                let title = s(&b["caption"]).lines().nth(1).unwrap();
                if title == "Из приложения" {
                    assert_eq!(bytes, image);
                }
                sent.push(title.to_string());
                Ok(json!({"message_id":sent.len(),"photo":[]}))
            })?;
        }
        sent.sort();
        assert_eq!(sent, ["Из приложения", "От агента"]);
        settings::save_prefs(&db, 1, &json!({"missions":false,"reminders":true}))?;
        missions::save(&db, 1, &web, false, true)?;
        telegram::notify_with(&a, &mut |_, _, _| panic!("notifications disabled"))?;
        Ok(())
    }

    #[test]
    fn chat_photos_retry_only_undelivered_cards() -> Result<()> {
        let (_dir, a, db) = fixture();
        let calls = [
            call(
                "create_mission",
                json!({"who":"self","type":"gift","title":"Подарок","note":"Личный код"}),
            ),
            call(
                "create_mission",
                json!({"who":"partner","type":"coffee","title":"Кофе"}),
            ),
        ];
        turn_with(
            &a,
            &db,
            1,
            77,
            &json!({"text":"Два поручения"}),
            10,
            |_, _, _| Ok(json!({"tool_calls":calls})),
        )?;
        let receipt = one(&db, "SELECT * FROM telegram_replies WHERE id=10", [])?;
        let mut sent = 0;
        let result = telegram::deliver(&a, &db, 77, &receipt, 45, |method, b, photo| {
            sent += 1;
            let bytes = photo.unwrap();
            let img = image::load_from_memory(&bytes)?;
            assert_eq!((img.width(), img.height()), (720, 720));
            assert_eq!(b["chat_id"], 77);
            let keys = &b["reply_markup"]["inline_keyboard"];
            if sent == 1 {
                assert_eq!(method, "editMessageMedia");
                assert_eq!(b["message_id"], 45);
                assert_eq!(b["media"]["media"], "attach://photo");
                assert!(s(&b["media"]["caption"]).contains("Подарок"));
                assert!(!b.to_string().contains("Личный код"));
                assert_eq!(keys[1][0]["callback_data"], "finish:1");
                assert_eq!(bytes, preview::load(&a, &db, 1, 1)?.unwrap());
                return Ok(json!(true));
            }
            assert_eq!(method, "sendPhoto");
            assert!(s(&b["caption"]).contains("Кофе"));
            assert!(keys[1].is_null());
            bail!("transport failure")
        });
        assert!(result.is_err());
        assert_eq!(sent, 2);
        let mut retried = 0;
        telegram::deliver(&a, &db, 77, &receipt, 0, |method, b, photo| {
            retried += 1;
            assert_eq!(method, "sendPhoto");
            assert_eq!(photo, preview::load(&a, &db, 2, 1)?);
            assert!(s(&b["caption"]).contains("Кофе"));
            assert!(b["message_id"].is_null());
            assert!(
                s(&b["reply_markup"]["inline_keyboard"][0][0]["web_app"]["url"])
                    .ends_with("mission=2")
            );
            Ok(json!({"message_id":46}))
        })?;
        assert_eq!(retried, 1);
        assert!(one(&db, "SELECT * FROM telegram_reply_cards", [])?.is_null());
        assert!(one(&db, "SELECT * FROM telegram_replies", [])?.is_null());
        assert_eq!(
            one(
                &db,
                "SELECT message_id FROM telegram_messages WHERE mission=1",
                []
            )?["message_id"],
            45
        );
        Ok(())
    }
    #[test]
    fn chat_replies_without_a_mission_have_no_inline_buttons() -> Result<()> {
        let (_dir, a, db) = fixture();
        for (update, progress, method) in [(1, 0, "sendMessage"), (2, 42, "editMessageText")] {
            record(&db, 1, update, "Куда именно?", None)?;
            let reply = one(&db, "SELECT * FROM telegram_replies WHERE id=?", [update])?;
            let mut sent = false;
            telegram::deliver(&a, &db, 77, &reply, progress, |op, body, photo| {
                assert_eq!(op, method);
                assert_eq!(body["text"], reply["text"]);
                assert!(body.get("reply_markup").is_none());
                assert!(photo.is_none());
                sent = true;
                Ok(json!({"message_id":42}))
            })?;
            assert!(sent);
        }
        Ok(())
    }

    #[test]
    fn chat_photo_rejected_falls_back_to_text_with_keyboard() -> Result<()> {
        let (_dir, a, db) = fixture();
        let create = call(
            "create_mission",
            json!({"who":"self","type":"parcel","title":"Забрать заказ"}),
        );
        turn_with(
            &a,
            &db,
            1,
            77,
            &json!({"text":"Поручение"}),
            10,
            |_, _, _| Ok(response(create.clone())),
        )?;
        let receipt = one(&db, "SELECT * FROM telegram_replies WHERE id=10", [])?;
        let mut methods = Vec::new();
        telegram::deliver(&a, &db, 77, &receipt, 0, |method, b, photo| {
            methods.push(method.to_owned());
            assert_eq!(
                b["reply_markup"]["inline_keyboard"][1][0]["callback_data"],
                "finish:1"
            );
            if method == "sendPhoto" {
                assert!(photo.is_some());
                assert_eq!(b["caption"], receipt["text"]);
                bail!(Fault(400, "bad image".into()))
            }
            assert!(photo.is_none());
            assert_eq!(b["text"], receipt["text"]);
            Ok(json!({"message_id":47}))
        })?;
        assert_eq!(methods, ["sendPhoto", "sendMessage"]);
        Ok(())
    }
    #[test]
    fn ambiguity_and_rollback() -> Result<()> {
        let (_dir, a, db) = fixture();
        let scope = SCOPES.join(" ");
        let session = Session {
            app: &a,
            db: &db,
            user: 1,
            scope: &scope,
            client: "test",
        };
        for i in 0..12 {
            session.call(
                "create_mission",
                &json!({"who":"self","title":format!("Забрать из СДЭК {i}")}),
            )?;
        }
        turn_with(
            &a,
            &db,
            1,
            77,
            &json!({"text":"Забрал из СДЭК"}),
            1,
            |_, _, _| Ok(response(call("search_missions", json!({"query":"сдеке"})))),
        )?;
        let dialog = parse(&one(&db, "SELECT turns FROM telegram_dialogs", [])?["turns"])?;
        assert_eq!(list(&dialog[1]["refs"]).len(), 10);
        let selected = &dialog[1]["refs"][1];
        turn_with(&a, &db, 1, 77, &json!({"text":"2"}), 2, |_, _, _| {
            Ok(response(call("finish_mission", selected.clone())))
        })?;
        assert_eq!(
            one(&db, "SELECT id FROM missions WHERE status='done'", [])?["id"],
            selected["id"]
        );
        let good = call("create_mission", json!({"who":"self","title":"Телефон"}));
        let bad = call("create_mission", json!({"who":"self","title":""}));
        assert!(
            turn_with(
                &a,
                &db,
                1,
                77,
                &json!({"text":"2 задачи"}),
                3,
                |_, _, _| Ok(json!({"tool_calls":[good,bad]}))
            )
            .is_err()
        );
        assert_eq!(one(&db, "SELECT count(*) n FROM missions", [])?["n"], 12);
        assert!(one(&db, "SELECT id FROM telegram_updates WHERE id=3", [])?.is_null());
        Ok(())
    }
    #[test]
    fn location_and_printer() -> Result<()> {
        let q = json!({"street":"Лесной проспект","house":"44","name":"Аптека"});
        assert_eq!(
            geo_query(&q, "Забрать в аптеке на Лесном 44 заказ 12345678")?,
            "Лесной проспект 44"
        );
        assert!(geo_query(&json!({"name":"заказ 12345678"}), "заказ 12345678").is_err());
        let mut b = json!({"title":"Распечатать звёздочки для ёлочек","location":"home"});
        let targets = [
            json!({"key":"home","place":{"name":"Home"}}),
            json!({"key":"Комната · Принтер","kind":"printer3d","inside":{"object":"printer"}}),
        ];
        argument(&mut b, &targets, true)?;
        assert_eq!(b["inside"]["object"], "printer");
        Ok(())
    }
    #[test]
    fn demo_layout_and_files() -> Result<()> {
        let (_dir, a, db) = fixture();
        db.execute("DELETE FROM users", [])?;
        settings::seed(&db, &a)?;
        assert_eq!(settings::layout(&db, None)?["version"], 1);
        let mut b = json!({"title":"Договор","type":"other","assignee":1,"documents":[{"name":"test.txt","data":"YWJj"}]});
        let id = missions::save(&db, 1, &b, false, false)?;
        b["id"] = json!(id);
        b["version"] = json!(1);
        b["assignee"] = json!(2);
        assert!(missions::save(&db, 2, &b, true, false).is_err());
        missions::save(&db, 1, &b, true, false)?;
        missions::change(&db, 2, &json!({"id":id,"version":2,"action":"finish"}))?;
        assert!(one(&db, "SELECT id FROM documents WHERE mission=?", [id])?.is_null());
        Ok(())
    }
}

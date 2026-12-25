use super::*;
pub const SCOPES: [&str; 4] = [
    "missions:create",
    "missions:read",
    "missions:edit",
    "missions:finish",
];
pub static TOOLS: LazyLock<Vec<V>> = LazyLock::new(|| {
    let mut create: V = serde_json::from_str(include_str!("../create.json")).unwrap();
    let p = &mut create["inputSchema"]["properties"];
    p["inside"] = json!({"type":"object","required":["version","room","level"],"additionalProperties":false,"properties":{"version":{"type":"integer"},"level":{"type":"integer"},"room":{"type":"string"},"object":{"type":"string"}}});
    let mut target =
        json!({"id":{"type":"integer","minimum":1},"version":{"type":"integer","minimum":1}});
    let finish = definition(
        "finish_mission",
        "Complete one active mission using its current id and version. Clarify ambiguity first.",
        target.clone(),
        &["id", "version"],
        false,
    );
    merge(&mut target, p);
    remove(&mut target, "requestId");
    remove(&mut target["type"], "default");
    target["addItems"] = target["items"].clone();
    target["removeItems"] = json!({"type":"array","maxItems":60,"description":"One-based positions of the original checklist to remove.","items":{"type":"integer","minimum":1,"maximum":60}});
    target["clear"] = json!({"type":"array","maxItems":3,"items":{"type":"string","enum":["due","lead","place"]}});
    let edit = definition(
        "edit_mission",
        "Patch only supplied fields of an active mission. Use search results for id and version. To reschedule supply due only, with timezone. Clarify ambiguity first.",
        target,
        &["id", "version"],
        false,
    );
    let search = definition(
        "search_missions",
        "BM25F search of up to ten active missions. Use keywords, order number, title, note, place or checklist. Ask which one if there are multiple matches.",
        json!({"query":{"type":"string","minLength":1,"maxLength":180}}),
        &["query"],
        true,
    );
    vec![create, search, edit, finish]
});
fn definition(name: &str, description: &str, properties: V, required: &[&str], read: bool) -> V {
    json!({"name":name,"description":description,"annotations":{"readOnlyHint":read,"destructiveHint":!read,"openWorldHint":false,"idempotentHint":read},"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false}})
}
fn validate(v: &V, p: &V) -> Result<()> {
    if let Some(e) = p["enum"].as_array() {
        valid(e.contains(v))?
    }
    match s(&p["type"]) {
        "object" => {
            valid(v.is_object() && list(&p["required"]).iter().all(|k| v.get(s(k)).is_some()))?;
            for (k, x) in v.as_object().unwrap() {
                validate(x, &p["properties"][k])?
            }
        }
        "array" => {
            valid(v.is_array() && list(v).len() <= n(&p["maxItems"]) as usize)?;
            for x in list(v) {
                validate(x, &p["items"])?
            }
        }
        "string" => valid(
            v.is_string()
                && s(v).trim().encode_utf16().count() >= n(&p["minLength"]) as usize
                && s(v).encode_utf16().count() <= p["maxLength"].as_u64().unwrap_or(800) as usize,
        )?,
        "integer" | "number" => valid(
            (p["type"] == "number" || v.is_i64())
                && v.as_f64().is_some_and(|x| {
                    x >= p["minimum"].as_f64().unwrap_or(f64::MIN)
                        && x <= p["maximum"].as_f64().unwrap_or(f64::MAX)
                }),
        )?,
        "boolean" => valid(v.is_boolean())?,
        _ => valid(false)?,
    }
    Ok(())
}
pub struct Session<'a> {
    pub db: &'a Db,
    pub user: i64,
    pub client: &'a str,
    pub scope: &'a str,
    pub app: &'a App,
}
impl Session<'_> {
    pub fn list(&self) -> Vec<&'static V> {
        TOOLS
            .iter()
            .zip(SCOPES)
            .filter_map(|(t, k)| self.scope.split_whitespace().any(|a| a == k).then_some(t))
            .collect()
    }
    pub fn call(&self, name: &str, a: &V) -> Result<V> {
        metrics::observe(
            if name == "search_missions" {
                "missions.search"
            } else {
                "missions.apply"
            },
            || self.execute(name, a),
        )
    }
    fn execute(&self, name: &str, a: &V) -> Result<V> {
        let Some(tool) = self.list().into_iter().find(|t| t["name"] == name) else {
            bail!(Fault(403, "Нет доступа к инструменту.".into()))
        };
        validate(a, &tool["inputSchema"])?;
        let db = self.db;
        let user = self.user;
        let bot = self.app.bot();
        if name == "search_missions" {
            return Ok(json!({"missions":search(db,user,s(&a["query"]))?}));
        }
        tx(db, || {
            if name == "finish_mission" {
                let mut b = a.clone();
                b["action"] = json!("finish");
                missions::change(db, user, &b)?;
                return Ok(self.link(n(&a["id"])));
            }
            let edit = name == "edit_mission";
            let mut body = json!({"type":"other"});
            let mut author = user;
            if edit {
                valid(a.as_object().unwrap().len() > 2)?;
                let row = missions::current(db, a)?;
                author = n(&row["author"]);
                body = parse(&row["details"])?;
                body["assignee"] = row["assignee"].clone();
                if let Some(items) = body["items"].as_array_mut() {
                    for (i, item) in items.iter_mut().enumerate() {
                        item["original"] = json!(i)
                    }
                }
                if a.get("addItems").is_some() || a.get("removeItems").is_some() {
                    valid(a.get("items").is_none())?;
                    let items = body["items"]
                        .as_array_mut()
                        .ok_or_else(|| Fault(400, "Нет списка.".into()))?;
                    let mut indices = HashSet::new();
                    for i in list(&a["removeItems"]) {
                        valid(n(i) > 0 && n(i) <= items.len() as i64 && indices.insert(n(i) - 1))?
                    }
                    items.retain(|v| !indices.contains(&n(&v["original"])));
                    items.extend_from_slice(list(&a["addItems"]));
                }
                for k in list(&a["clear"]) {
                    valid(a.get(s(k)).is_none())?;
                    body[s(k)] = V::Null;
                    if k == "due" {
                        body["lead"] = V::Null
                    }
                    if k == "place" {
                        body["inside"] = V::Null
                    }
                }
            }
            merge(&mut body, a);
            let key = s(&a["requestId"]);
            let fingerprint = fingerprint(a);
            if !key.is_empty() {
                let old = one(
                    db,
                    "SELECT * FROM mcp_requests WHERE user=? AND client=? AND key=?",
                    params![user, self.client, key],
                )?;
                if !old.is_null() {
                    check(
                        old["fingerprint"] == fingerprint,
                        400,
                        "requestId уже использован для другой миссии.",
                    )?;
                    return Ok(self.link(n(&old["mission"])));
                }
            }
            if !a["who"].is_null() {
                body["assignee"] = json!(match s(&a["who"]) {
                    "self" => user,
                    "together" => 3 - author,
                    _ => 3 - user,
                });
                body["together"] = json!(a["who"] == "together")
            }
            if let Some(d) = a["due"].as_str() {
                let full = if d.len() > 16 && matches!(d.as_bytes()[16], b'Z' | b'+' | b'-') {
                    format!("{}:00{}", &d[..16], &d[16..])
                } else {
                    d.to_string()
                };
                let dt = chrono::DateTime::parse_from_rfc3339(&full)
                    .map_err(|_| Fault(400, "Укажите срок с часовым поясом.".into()))?;
                body["due"] = json!(dt.timestamp_millis())
            }
            valid(a["lead"].is_null() || bot && !body["due"].is_null())?;
            let locations = ["inside", "location", "place"]
                .iter()
                .filter(|k| !a[**k].is_null())
                .count();
            valid(locations <= 1)?;
            if locations == 1 {
                body["inside"] = a["inside"].clone();
                body["place"] = a["place"].clone()
            }
            if let Some(loc) = a["location"].as_str() {
                let slot = match loc {
                    "home" => "home".into(),
                    "my_work" => format!("work{user}"),
                    _ => format!("work{}", 3 - user),
                };
                let v = one(db, "SELECT place FROM places WHERE slot=?", [slot])?;
                check(!v.is_null(), 400, "Место не настроено.")?;
                body["place"] = parse(&v["place"])?
            }
            let id = missions::save(db, user, &body, edit, bot)?;
            if !edit || bot {
                preview::save(db, self.app, id)?;
            }
            if !key.is_empty() {
                db.execute(
                    "INSERT INTO mcp_requests VALUES(?,?,?,?,?)",
                    params![user, self.client, key, fingerprint, id],
                )?;
            }
            Ok(self.link(id))
        })
    }
    fn link(&self, id: i64) -> V {
        json!({"id":id,"url":format!("{}/?mission={id}",self.app.public)})
    }
}
fn fingerprint(a: &V) -> String {
    let p = &a["place"];
    let coords = p
        .is_object()
        .then(|| json!([p["name"], p["lat"], p["lng"], p["address"]]));
    let items = a["items"].as_array().map(|l| {
        l.iter()
            .map(|i| json!([i["name"], i["optional"]]))
            .collect::<Vec<_>>()
    });
    let mut v = json!([
        a["who"],
        a["location"],
        coords,
        a["title"],
        a["note"],
        a["type"].as_str().unwrap_or("other"),
        items,
        a["warmth"],
        a["due"],
        a["lead"]
    ]);
    if !a["inside"].is_null() {
        v.as_array_mut().unwrap().push(a["inside"].clone())
    }
    sha(&v.to_string())
}
fn tokens(t: &str) -> Vec<String> {
    static END: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new("^([а-я]{3,}?)(иями|ами|ями|ого|ему|ому|ыми|ими|ах|ях|ов|ев|ам|ям|ом|ем|ой|ей|ую|ая|ия|ие|ий|ый|ые|ое|ю|я|а|у|е|и|ы|о|ь)$").unwrap()
    });
    t.to_lowercase()
        .replace('ё', "е")
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| {
            !w.is_empty()
                && !"и в во на с со к по за от из для у о а об я мы"
                    .split_whitespace()
                    .any(|x| x == *w)
        })
        .map(|w| match w.trim_end_matches(['а', 'е', 'у']) {
            "озон" => "ozon".into(),
            "сдек" | "сдэк" => "cdek".into(),
            "вб" | "wb" | "вайлдберриз" | "вайлдберрис" => {
                "wildberries".into()
            }
            _ => END.replace(w, "$1").into_owned(),
        })
        .collect()
}
fn search(db: &Db, user: i64, q: &str) -> Result<Vec<V>> {
    let mut docs = vec![];
    for mut v in rows(
        db,
        "SELECT m.id,m.version,m.details,m.assignee,a.name authorName,u.name assigneeName FROM missions m JOIN users a ON a.id=m.author JOIN users u ON u.id=m.assignee WHERE m.finished IS NULL ORDER BY m.id DESC",
        [],
    )? {
        let mut d = parse(&remove(&mut v, "details"))?;
        remove(&mut d, "authorReminder");
        merge(&mut v, &d);
        let category = match s(&v["type"]) {
            "parcel" => "посылка пвз",
            "coffee" => "кофе",
            "shopping" => "покупки",
            "pharmacy" => "аптека",
            "food" => "еда",
            "walk" => "прогулка",
            "date" => "свидание",
            "workout" => "тренировка",
            "gift" => "подарок",
            _ => "",
        };
        let parts = [
            tokens(s(&v["title"])),
            tokens(&format!(
                "{} {} {}",
                s(&v["inside"]["label"]),
                s(&v["place"]["name"]),
                s(&v["place"]["address"])
            )),
            tokens(
                &list(&v["items"])
                    .iter()
                    .map(|i| s(&i["name"]))
                    .collect::<Vec<_>>()
                    .join(" "),
            ),
            tokens(s(&v["note"])),
            tokens(&format!("{} {category}", s(&v["type"]))),
            tokens(&format!(
                "{} {}",
                if v["together"] == true {
                    format!("вместе {}", s(&v["authorName"]))
                } else {
                    String::new()
                },
                s(&v["assigneeName"])
            )),
        ];
        v["who"] = json!(if v["together"] == true {
            "together"
        } else if v["assignee"] == user {
            "self"
        } else {
            "partner"
        });
        if let Some(ms) = v["due"].as_i64() {
            v["due"] = json!(chrono::DateTime::from_timestamp_millis(ms).map(|d| d.to_rfc3339()))
        }
        docs.push((v, parts, 0f64))
    }
    let avg: [f64; 6] = std::array::from_fn(|i| {
        let lens = docs.iter().map(|d| d.1[i].len()).filter(|x| *x > 0);
        lens.clone().sum::<usize>().max(1) as f64 / lens.count().max(1) as f64
    });
    for t in tokens(q)
        .into_iter()
        .collect::<std::collections::BTreeSet<_>>()
    {
        let count = docs.len() as f64;
        let mut hits = vec![];
        for (_, fields, score) in &mut docs {
            let mut tf = 0.;
            for (i, (w, b)) in [
                (4., 0.35),
                (2.5, 0.4),
                (2., 0.6),
                (1., 0.45),
                (1., 0.),
                (0.6, 0.),
            ]
            .into_iter()
            .enumerate()
            {
                let f = &fields[i];
                tf += w * f.iter().filter(|x| **x == t).count() as f64
                    / (1. - b + b * f.len() as f64 / avg[i]);
            }
            if tf > 0. {
                hits.push((score, tf))
            }
        }
        let idf = ((count + 1.) / (hits.len() as f64 + 0.5)).ln();
        for (score, tf) in hits {
            *score += idf * 2.2 * tf / (1.2 + tf)
        }
    }
    docs.sort_by(|a, b| b.2.total_cmp(&a.2));
    Ok(docs
        .into_iter()
        .filter(|d| d.2 > 0.)
        .take(10)
        .map(|d| d.0)
        .collect())
}
pub fn rpc(session: &Session, h: &HeaderMap, b: &V) -> Result<Response> {
    let versions = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"];
    let info = json!({"name":"sidequest","version":env!("CARGO_PKG_VERSION")});
    let id = &b["id"];
    let m = s(&b["method"]);
    let p = &b["params"];
    let meta = &p["_meta"];
    let err = |status, code: i32, message: &str| {
        json_response(
            status,
            json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}}),
        )
    };
    if b["jsonrpc"] != "2.0"
        || m.is_empty()
        || b.get("params").is_some() && !p.is_object()
        || b.get("id").is_some() && !id.is_string() && !id.is_i64()
    {
        return Ok(err(400, -32600, "Invalid request"));
    }
    let version = header(h, "mcp-protocol-version");
    let declared = &meta["io.modelcontextprotocol/protocolVersion"];
    let modern = version == versions[0] || !declared.is_null() || m == "server/discover";
    if modern
        && (version.is_empty()
            || declared != version
            || header(h, "mcp-method") != m
            || (m == "tools/call" || h.contains_key("mcp-name"))
                && p["name"] != header(h, "mcp-name"))
    {
        return Ok(err(400, -32020, "Header mismatch"));
    }
    if !version.is_empty() && !versions.contains(&version) {
        return Ok(json_response(
            400,
            json!({"jsonrpc":"2.0","id":id,"error":{"code":-32022,"message":"Unsupported protocol version","data":{"supported":versions,"requested":version}}}),
        ));
    }
    if modern
        && (version != versions[0]
            || !meta["io.modelcontextprotocol/clientInfo"].is_object()
            || !meta["io.modelcontextprotocol/clientCapabilities"].is_object())
    {
        return Ok(err(400, -32602, "Invalid metadata"));
    }
    if id.is_null() {
        return Ok(if m.starts_with("notifications/") {
            StatusCode::ACCEPTED.into_response()
        } else {
            err(400, -32600, "Missing request id")
        });
    }
    let mut v = match m {
        "server/discover" => {
            json!({"supportedVersions":versions,"capabilities":{"tools":{}},"_meta":{"io.modelcontextprotocol/serverInfo":info}})
        }
        "initialize" if !modern => {
            json!({"protocolVersion":if versions[1..].contains(&s(&p["protocolVersion"])){s(&p["protocolVersion"])}else{versions[1]},"capabilities":{"tools":{}},"serverInfo":info})
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools":session.list()}),
        "tools/call" => {
            let name = s(&p["name"]);
            if !session.list().iter().any(|t| t["name"] == name) {
                return Ok(err(200, -32602, "Unknown tool"));
            }
            match session.call(name, &p["arguments"]) {
                Ok(data) => {
                    let text = if name == "search_missions" {
                        data.to_string()
                    } else {
                        format!(
                            "{} {}",
                            match name {
                                "create_mission" => "Миссия создана.",
                                "edit_mission" => "Миссия изменена.",
                                _ => "Миссия выполнена.",
                            },
                            s(&data["url"])
                        )
                    };
                    let mut content = vec![json!({"type":"text","text":text})];
                    // A replay with a create-only token must never return a later web edit.
                    if name == "create_mission"
                        && let Some(jpeg) = preview::created(session.db, n(&data["id"]))?
                    {
                        content.push(json!({"type":"image","mimeType":"image/jpeg","data":STANDARD.encode(jpeg)}));
                    }
                    json!({"content":content,"structuredContent":data,"isError":false})
                }
                Err(e) if e.is::<Fault>() => {
                    json!({"isError":true,"content":[{"type":"text","text":e.to_string()}]})
                }
                Err(e) => return Err(e),
            }
        }
        _ => {
            return Ok(err(
                if modern { 404 } else { 200 },
                -32601,
                "Method not found",
            ));
        }
    };
    if modern {
        v["resultType"] = json!("complete");
        if matches!(m, "tools/list" | "server/discover") {
            v["cacheScope"] = json!("private");
            v["ttlMs"] = json!(300000)
        }
    }
    Ok(Json(json!({"jsonrpc":"2.0","id":id,"result":v})).into_response())
}

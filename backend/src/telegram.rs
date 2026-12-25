use super::*;
use reqwest::blocking::{Client, multipart};
use rusqlite::OptionalExtension;
pub fn token() -> Result<String> {
    let t = env("BOT_TOKEN");
    match env("TELEGRAM_ENABLED").as_str() {
        "false" => Ok(String::new()),
        "true" if t.is_empty() => bail!("Задайте BOT_TOKEN"),
        "" | "true" => Ok(t),
        _ => bail!("Проверьте TELEGRAM_ENABLED"),
    }
}
pub fn secret(a: &App) -> String {
    hex::encode(mac(
        a.token.as_bytes(),
        &format!("sidequest:webhook:{}", a.public),
    ))
}
pub fn client(timeout: Duration) -> Result<Client> {
    Ok(Client::builder()
        .timeout(timeout)
        .redirect(reqwest::redirect::Policy::none())
        .build()?)
}
fn request(a: &App, method: &str, b: V, photo: Option<Vec<u8>>) -> Result<V> {
    metrics::observe("telegram.send", || {
        let req = client(Duration::from_secs(15))?
            .post(format!("https://api.telegram.org/bot{}/{method}", a.token));
        let response = if let Some(bytes) = photo {
            let mut form = multipart::Form::new().part(
                "photo",
                multipart::Part::bytes(bytes)
                    .file_name("map.jpg")
                    .mime_str("image/jpeg")?,
            );
            for (k, v) in b.as_object().unwrap() {
                form = form.text(
                    k.clone(),
                    v.as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| v.to_string()),
                )
            }
            req.multipart(form)
        } else {
            req.json(&b)
        };
        let r = response
            .send()
            .map_err(|_| anyhow::anyhow!("Telegram недоступен"))?;
        let status = r.status().as_u16();
        let data: V = r.json().unwrap_or_default();
        let msg = s(&data["description"]).to_lowercase();
        if msg.contains("message is not modified") {
            return Ok(json!(true));
        }
        if msg.contains("message to be replied not found")
            || msg.contains("message to reply not found")
            || msg.contains("message to edit not found")
        {
            bail!(Fault(404, "Сообщение удалено.".into()))
        }
        check(
            data["ok"] == true,
            if status >= 400 { status } else { 502 },
            "Telegram отклонил запрос.",
        )?;
        Ok(data["result"].clone())
    })
}
pub fn webhook(a: &App, args: &[String]) -> Result<()> {
    ensure!(
        a.bot() && matches!(Url::parse(&a.public)?.port(), None | Some(80 | 88 | 8443)),
        "Проверьте настройки Telegram"
    );
    let url = format!("{}/api/telegram/webhook", a.public);
    let info = request(a, "getWebhookInfo", json!({}), None)?;
    ensure!(
        s(&info["url"]).is_empty() || info["url"] == url,
        "У бота настроен другой адрес"
    );
    match args.first().map(String::as_str) {
        Some("status") => {
            println!(
                "Вебхук {}. В очереди {}",
                s(&info["url"]),
                info["pending_update_count"]
            );
            if let Some(t) = info["last_error_date"]
                .as_i64()
                .and_then(|x| chrono::DateTime::from_timestamp(x, 0))
            {
                println!("Последняя ошибка доставки {t}");
            }
        }
        Some("delete") => {
            request(a, "deleteWebhook", json!({}), None)?;
        }
        Some("set") => {
            request(
                a,
                "setWebhook",
                json!({"url":url,"secret_token":secret(a),"allowed_updates":["message","callback_query"]}),
                None,
            )?;
        }
        _ => bail!("webhook set | status | delete"),
    }
    Ok(())
}
fn keyboard(a: &App, id: Option<i64>, finish: bool) -> V {
    let url = id
        .map(|i| format!("{}/?mission={i}", a.public))
        .unwrap_or_else(|| a.public.clone());
    let mut keys = vec![
        json!([{"text":if id.is_some(){"Открыть миссию"}else{"Открыть миссии"},"web_app":{"url":url}}]),
    ];
    if finish && let Some(i) = id {
        keys.push(json!([{"text":"Выполнить миссию","callback_data":format!("finish:{i}")}]))
    }
    json!({"inline_keyboard":keys})
}
pub fn send(a: &App, chat: i64, msg: &str, id: Option<i64>) -> Result<V> {
    request(
        a,
        "sendMessage",
        json!({"chat_id":chat,"text":msg,"reply_markup":keyboard(a,id,false)}),
        None,
    )
}
fn action(db: &Db, chat: i64, m: i64, msg: i64) -> Result<()> {
    if msg > 0 {
        db.execute("INSERT OR REPLACE INTO telegram_actions SELECT telegram,?,? FROM users WHERE telegram=?",params![msg,m,chat])?;
    }
    Ok(())
}
fn callback(db: &Db, q: &V, update: i64) -> Result<V> {
    let msg = &q["message"];
    let chat = n(&msg["chat"]["id"]);
    let id = s(&q["data"])
        .strip_prefix("finish:")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or_default();
    let ans = |txt: &str, alert: bool| json!({"method":"answerCallbackQuery","callback_query_id":q["id"],"text":txt,"show_alert":alert});
    let unavailable = ans(
        "Кнопка больше недоступна. Откройте миссию в приложении.",
        true,
    );
    if msg["chat"]["type"] != "private"
        || chat <= 0
        || q["from"]["id"] != chat
        || q["from"]["is_bot"] == true
        || n(&msg["message_id"]) <= 0
        || id <= 0
        || msg.get("forward_origin").is_some()
        || msg.get("via_bot").is_some()
    {
        return Ok(unavailable);
    }
    tx(db, || {
        let row = one(
            db,
            "SELECT u.id user,m.version FROM users u JOIN missions m ON m.id=?1 WHERE u.telegram=?2 AND m.finished IS NULL AND (EXISTS(SELECT 1 FROM telegram_messages WHERE mission=?1 AND chat=?2 AND message_id=?3) OR EXISTS(SELECT 1 FROM telegram_actions WHERE mission=?1 AND chat=?2 AND message_id=?3))",
            params![id, chat, msg["message_id"]],
        )?;
        if row.is_null()
            || db.execute(
                "INSERT OR IGNORE INTO telegram_updates VALUES(?,?)",
                [update, now()],
            )? == 0
        {
            return Ok(unavailable);
        }
        match missions::change(
            db,
            n(&row["user"]),
            &json!({"id":id,"version":row["version"],"action":"finish"}),
        ) {
            Ok(()) => Ok(ans("Миссия выполнена", false)),
            Err(e) if e.is::<Fault>() => Ok(ans(&e.to_string(), true)),
            Err(e) => Err(e),
        }
    })
}
pub fn receive(a: &App, b: &V) -> Result<Response> {
    let db = a.db()?;
    let update = n(&b["update_id"]);
    valid(b["update_id"].is_i64() && update >= 0)?;
    if b["callback_query"].is_object() {
        return Ok(Json(callback(&db, &b["callback_query"], update)?).into_response());
    }
    let msg = &b["message"];
    let chat = n(&msg["chat"]["id"]);
    let text = s(&msg["text"]).trim();
    let ok = Json(json!({"ok":true})).into_response();
    if msg["chat"]["type"] != "private"
        || msg["from"]["id"] != chat
        || chat <= 0
        || text.is_empty()
        || msg["from"]["is_bot"] == true
    {
        return Ok(ok);
    }
    let user = n(&one(&db, "SELECT id FROM users WHERE telegram=?", [chat])?["id"]);
    if user == 0 || text.starts_with("/start") {
        if db.execute(
            "INSERT OR IGNORE INTO telegram_updates VALUES(?,?)",
            [update, now()],
        )? > 0
        {
            send(
                a,
                chat,
                "Войдите в Sidequest через кнопку ниже. Можно создавать, искать, менять и выполнять миссии. Модель получает диалог, имена, названия мест и до 10 найденных миссий с заметками и списками. Для поиска на карте Photon получает название или адрес и примерный район. Отмена /cancel.",
                None,
            )?;
        }
        return Ok(ok);
    }
    let _guard = a.dialogs[(user - 1) as usize]
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let linked = || -> Result<bool> {
        Ok(one(&db, "SELECT telegram FROM users WHERE id=?", [user])?["telegram"] == chat)
    };
    if !linked()? {
        return Ok(ok);
    }
    let mut receipt = one(
        &db,
        "SELECT * FROM telegram_replies WHERE id=? AND user=?",
        [update, user],
    )?;
    let mut progress = 0;
    if receipt.is_null() {
        if !one(&db, "SELECT id FROM telegram_updates WHERE id=?", [update])?.is_null() {
            return Ok(ok);
        }
        if text == "/sync" {
            let r = &msg["reply_to_message"];
            let url = s(&r["reply_markup"]["inline_keyboard"][0][0]["web_app"]["url"]);
            let id = url
                .strip_prefix(&format!("{}/?mission=", a.public))
                .and_then(|x| x.parse::<i64>().ok())
                .unwrap_or_default();
            let heading = r["caption"].as_str().unwrap_or(s(&r["text"]));
            let success=r["chat"]["id"]==chat&&r["from"]["is_bot"]==true&&r["forward_origin"].is_null()&&r["via_bot"].is_null()&&n(&r["message_id"])>0&&(heading.starts_with("Новая миссия · ")||heading.starts_with("Планы вдвоём · "))&&db.execute("INSERT INTO telegram_messages SELECT m.id,u.telegram,?,?,m.version FROM missions m JOIN users u ON u.id=m.assignee WHERE m.id=? AND u.telegram=? AND m.finished IS NULL AND m.author<>m.assignee AND m.announced IS NOT NULL ON CONFLICT(mission) DO UPDATE SET pending=excluded.pending WHERE chat=excluded.chat AND message_id=excluded.message_id",params![r["message_id"],r["photo"].is_array(),id,chat])?>0;
            if !success {
                send(
                    a,
                    chat,
                    "Ответьте /sync на исходную карточку активной миссии.",
                    None,
                )?;
            }
            db.execute(
                "INSERT OR IGNORE INTO telegram_updates VALUES(?,?)",
                [update, now()],
            )?;
            return Ok(ok);
        }
        if text.starts_with('/') && text != "/cancel" {
            return Ok(ok);
        }
        let result = std::thread::scope(|scope| {
            let (tx, rx) = std::sync::mpsc::channel::<()>();
            let timer = scope.spawn(move || {
                if matches!(
                    rx.recv_timeout(Duration::from_secs(2)),
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                ) {
                    send(
                        a,
                        chat,
                        "Разбираю поручение… Это может занять до пяти минут.",
                        None,
                    )
                    .ok()
                    .map(|r| n(&r["message_id"]))
                    .unwrap_or_default()
                } else {
                    0
                }
            });
            let result = crate::chat::turn(a, &db, user, chat, msg, update);
            let _ = tx.send(());
            progress = timer.join().unwrap_or_default();
            result
        });
        if !linked()? {
            return Ok(ok);
        }
        if let Err(e) = result {
            let err = if e.is::<Fault>() {
                e.to_string()
            } else {
                "Провайдер не отвечает. Ничего не изменено. Повторите сообщение позже.".into()
            };
            crate::chat::record(&db, user, update, &err, None)?;
        }
        receipt = one(
            &db,
            "SELECT * FROM telegram_replies WHERE id=? AND user=?",
            [update, user],
        )?;
    }
    if receipt.is_null() || !linked()? {
        return Ok(ok);
    }
    let id = receipt["mission"].as_i64();
    let finish=id.is_some()&&!one(&db,"SELECT 1 FROM missions WHERE id=?1 AND finished IS NULL AND (assignee=?2 OR (author=?2 AND json_extract(details,'$.together')))",params![id,user])?.is_null();
    let mut payload =
        json!({"chat_id":chat,"text":receipt["text"],"reply_markup":keyboard(a,id,finish)});
    let mut sent = None;
    if progress > 0 {
        payload["message_id"] = json!(progress);
        match request(a, "editMessageText", payload.clone(), None) {
            Ok(_) => sent = Some(progress),
            Err(e)
                if e.downcast_ref::<Fault>()
                    .is_some_and(|f| matches!(f.0, 400 | 404)) => {}
            Err(e) => return Err(e),
        }
        remove(&mut payload, "message_id");
    }
    let message = if let Some(m) = sent {
        m
    } else {
        n(&request(a, "sendMessage", payload, None)?["message_id"])
    };
    if let Some(i) = id {
        action(&db, chat, i, message)?
    }
    db.execute("DELETE FROM telegram_replies WHERE id=?", [update])?;
    Ok(ok)
}
pub fn deadline(a: &App, d: &V) -> String {
    if let Some(t) = chrono::DateTime::from_timestamp_millis(n(&d["due"]))
        && !d["due"].is_null()
    {
        format!(
            "{} {}",
            if d["together"] == true {
                "Встреча"
            } else {
                "До"
            },
            t.with_timezone(&a.tz).format("%d.%m, %H:%M GMT%:z")
        )
    } else {
        "Без срока".into()
    }
}
fn card(a: &App, d: &V, author: &str, remind: bool, done: bool) -> (String, V) {
    let heading = if done {
        "✓ Выполнено".into()
    } else if remind {
        "Скоро срок миссии".into()
    } else {
        format!(
            "{} · {author}",
            if d["together"] == true {
                "Планы вдвоём"
            } else {
                "Новая миссия"
            }
        )
    };
    let title = s(&d["title"]);
    let mut text = format!(
        "{heading}\n{title}\n{}♡ · {}",
        "+".repeat(n(&d["warmth"]).clamp(1, 3) as usize),
        deadline(a, d)
    );
    if !d["inside"].is_null() {
        text += &format!(
            "\nДом · {} этаж · {}",
            d["inside"]["level"],
            s(&d["inside"]["label"])
        )
    }
    let p = &d["place"];
    for k in ["name", "address"] {
        if !s(&p[k]).is_empty() && (k != "address" || p[k] != p["name"]) {
            text.push('\n');
            text += s(&p[k])
        }
    }
    let entities = if done {
        json!([{"type":"strikethrough","offset":heading.encode_utf16().count()+1,"length":title.encode_utf16().count()}])
    } else {
        json!([])
    };
    (text, entities)
}
pub fn notify(a: &App) -> Result<()> {
    let db = a.db()?;
    let at = now();
    db.execute("DELETE FROM telegram_dialogs WHERE expires<=?", [at])?;
    db.execute(
        "DELETE FROM telegram_updates WHERE received<?",
        [at - 7 * 86400000],
    )?;
    let mut contacted = HashSet::new();
    for row in rows(&db, include_str!("../notify.sql"), [at, at])? {
        let chat = n(&row["telegram"]);
        let id = n(&row["id"]);
        let d = parse(&row["details"])?;
        let user = n(&row["recipient"]);
        if contacted.contains(&chat) || d["due"].as_i64().is_some_and(|t| t <= at) {
            continue;
        }
        let prefs = settings::prefs(&db, user)?;
        let remind =
            prefs["reminders"] == true && row["reminder"].as_i64().is_some_and(|t| t <= at);
        if !remind && (row["own"] == 1 || prefs["missions"] == false) {
            continue;
        }
        let target = one(
            &db,
            "SELECT t.message_id FROM missions m JOIN users u ON u.id=? LEFT JOIN telegram_messages t ON t.mission=m.id AND t.chat=u.telegram WHERE m.id=? AND m.finished IS NULL AND u.telegram=? AND m.version=? AND (m.announced IS NULL OR ?)",
            params![user, id, chat, row["version"], remind],
        )?;
        if target.is_null() {
            continue;
        }
        contacted.insert(chat);
        let mut payload = json!({"chat_id":chat,"reply_markup":keyboard(a,Some(id),true)});
        let mut reply = None;
        if remind && let Some(mid) = target["message_id"].as_i64() {
            let mut p = payload.clone();
            p["reply_parameters"] = json!({"message_id":mid});
            p["text"] = json!(format!(
                "Напоминаю о миссии «{}». Срок через {} мин.",
                s(&d["title"]),
                (n(&d["due"]) - at + 59999) / 60000
            ));
            match request(a, "sendMessage", p, None) {
                Ok(v) => reply = Some(v),
                Err(e) if e.downcast_ref::<Fault>().is_some_and(|f| f.0 == 404) => {
                    db.execute(
                        "DELETE FROM telegram_messages WHERE mission=? AND chat=? AND message_id=?",
                        [id, chat, mid],
                    )?;
                }
                Err(_) => continue,
            }
        }
        let sent = if let Some(v) = reply {
            v
        } else {
            let preview: Option<Vec<u8>> = db
                .query_row("SELECT jpeg FROM previews WHERE mission=?", [id], |r| {
                    r.get(0)
                })
                .optional()?;
            let (method, k) = if preview.is_some() {
                ("sendPhoto", "caption")
            } else {
                ("sendMessage", "text")
            };
            payload[k] = json!(card(a, &d, s(&row["name"]), remind, false).0);
            let Ok(sent) = request(a, method, payload, preview) else {
                continue;
            };
            sent
        };
        tx(&db, || {
            if remind {
                action(&db, chat, id, n(&sent["message_id"]))?
            } else if n(&sent["message_id"]) > 0 {
                db.execute("INSERT OR REPLACE INTO telegram_messages SELECT m.id,u.telegram,?,?,CASE WHEN m.version=? THEN 0 ELSE m.version END FROM missions m JOIN users u ON u.id=m.assignee WHERE m.id=? AND m.assignee=? AND u.telegram=? AND (m.finished IS NULL OR m.status='done')",params![sent["message_id"],sent["photo"].is_array(),row["version"],id,user,chat])?;
            }
            if row["own"] == 1 {
                db.execute("UPDATE missions SET details=json_remove(details,'$.authorReminder') WHERE id=? AND json_extract(details,'$.authorReminder')=?",params![id,row["reminder"]])?;
            } else {
                db.execute("UPDATE missions SET announced=?,reminder=CASE WHEN reminder=? THEN NULL ELSE reminder END WHERE id=? AND assignee=?",params![at,if remind{row["reminder"].clone()}else{V::Null},id,user])?;
            }
            Ok(())
        })?
    }
    for row in rows(
        &db,
        "SELECT t.*,m.status,m.details,m.assignee,a.name FROM telegram_messages t JOIN missions m ON m.id=t.mission JOIN users u ON u.id=m.assignee AND u.telegram=t.chat JOIN users a ON a.id=m.author WHERE t.pending>0 OR m.status='done'",
        [],
    )? {
        let done = row["status"] == "done";
        let id = n(&row["mission"]);
        let photo = row["photo"] == 1;
        let mut forget = done;
        if done || settings::prefs(&db, n(&row["assignee"]))?["missions"] == true {
            let (t, entities) = card(a, &parse(&row["details"])?, s(&row["name"]), false, done);
            let mut b = json!({"chat_id":row["chat"],"message_id":row["message_id"],"reply_markup":keyboard(a,Some(id),!done)});
            let preview: Option<Vec<u8>> = db
                .query_row("SELECT jpeg FROM previews WHERE mission=?", [id], |r| {
                    r.get(0)
                })
                .optional()?;
            let method = if preview.is_some() {
                b["media"] = json!({"type":"photo","media":"attach://photo","caption":t,"caption_entities":entities});
                "editMessageMedia"
            } else if photo {
                b["caption"] = json!(t);
                b["caption_entities"] = entities;
                "editMessageCaption"
            } else {
                b["text"] = json!(t);
                b["entities"] = entities;
                "editMessageText"
            };
            let has_photo = photo || preview.is_some();
            match request(a, method, b, preview) {
                Err(e) if e.downcast_ref::<Fault>().is_some_and(|f| f.0 == 404) => forget = true,
                Err(_) => continue,
                Ok(_) => {
                    db.execute(
                        "UPDATE telegram_messages SET photo=? WHERE mission=? AND message_id=?",
                        params![has_photo, id, row["message_id"]],
                    )?;
                }
            }
        }
        db.execute(if forget{"DELETE FROM telegram_messages WHERE mission=? AND pending=? AND message_id=?"}else{"UPDATE telegram_messages SET pending=0 WHERE mission=? AND pending=? AND message_id=?"},params![id,row["pending"],row["message_id"]])?;
    }
    for r in rows(
        &db,
        "SELECT t.* FROM telegram_actions t JOIN missions m ON t.mission=m.id LEFT JOIN users u ON u.telegram=t.chat WHERE m.finished IS NOT NULL OR (u.id<>m.assignee AND NOT (m.author=u.id AND json_extract(m.details,'$.together')))",
        [],
    )? {
        let b = json!({"chat_id":r["chat"],"message_id":r["message_id"],"reply_markup":keyboard(a,r["mission"].as_i64(),false)});
        if let Err(e) = request(a, "editMessageReplyMarkup", b, None)
            && !e
                .downcast_ref::<Fault>()
                .is_some_and(|f| matches!(f.0, 400 | 404))
        {
            continue;
        }
        db.execute(
            "DELETE FROM telegram_actions WHERE chat=? AND message_id=?",
            params![r["chat"], r["message_id"]],
        )?;
    }
    Ok(())
}

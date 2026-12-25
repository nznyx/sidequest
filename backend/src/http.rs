use super::*;
use rusqlite::OptionalExtension;
pub async fn handle(State(app): State<Arc<App>>, req: Request) -> Response {
    let (p, body) = req.into_parts();
    let path = p.uri.path();
    let max = match path {
        "/api/missions" => 21200000,
        "/api/edit" => 1600000,
        "/api/photo" => 2900000,
        "/api/document" => 5600000,
        "/api/layout" => 150000,
        "/api/favorites" => 140000,
        "/api/telegram/webhook" => 1048576,
        "/mcp" => 65536,
        _ => 32768,
    };
    let Ok(bytes) = to_bytes(body, max).await else {
        return json_response(413, json!({"error":"Слишком большой запрос."}));
    };
    let bot = app.bot();
    let mut response = match tokio::task::spawn_blocking(move || {
        let path = p.uri.path();
        let method = p.method.as_str();
        let h = &p.headers;
        metrics::http(path, method, || {
            if !app.public.is_empty()
                && (path == "/mcp"
                    || path.starts_with("/oauth/")
                    || path.starts_with("/.well-known/"))
            {
                return oauth::route(
                    &app,
                    &app.db()?,
                    method,
                    path,
                    p.uri.query().unwrap_or_default(),
                    h,
                    &bytes,
                );
            }
            if !path.starts_with("/api/") {
                return static_file(method, path, bot);
            }
            if path == "/api/telegram/webhook" {
                check(bot && method == "POST", 404, "Нет страницы.")?;
                check(
                    eq(
                        header(h, "x-telegram-bot-api-secret-token"),
                        &telegram::secret(&app),
                    ),
                    403,
                    "Недоступно.",
                )?;
                return telegram::receive(&app, &body_json(h, &bytes)?);
            }
            check(header(h, "x-sidequest") == "1", 403, "Недоступно.")?;
            let b = if method == "POST" {
                body_json(h, &bytes)?
            } else {
                V::Null
            };
            api(&app, &app.db()?, method, path, h, &b)
        })
    })
    .await
    {
        Ok(Ok(r)) => r,
        Ok(Err(e)) if e.is::<Fault>() => {
            let f = e.downcast_ref::<Fault>().unwrap();
            json_response(f.0, json!({"error":f.1}))
        }
        _ => json_response(500, json!({"error":"Ошибка сервера."})),
    };
    let h = response.headers_mut();
    h.insert("x-content-type-options", "nosniff".parse().unwrap());
    h.entry("referrer-policy")
        .or_insert("strict-origin-when-cross-origin".parse().unwrap());
    h.entry("cache-control")
        .or_insert("no-store".parse().unwrap());
    let (tg, frames) = if bot {
        (
            " https://telegram.org",
            " https://web.telegram.org https://*.telegram.org",
        )
    } else {
        ("", "")
    };
    h.entry("content-security-policy").or_insert(format!("default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'{tg}; worker-src 'self' blob:; img-src 'self' blob: data:; connect-src 'self' https://api.open-meteo.com https://tiles.openfreemap.org https://photon.komoot.io https://gibs.earthdata.nasa.gov; frame-ancestors 'self'{frames}; base-uri 'none'; form-action 'self'; object-src 'none'").parse().unwrap());
    response
}
pub fn body_json(h: &HeaderMap, bytes: &[u8]) -> Result<V> {
    check(
        header(h, "content-type")
            .split(';')
            .next()
            .unwrap()
            .trim()
            .eq_ignore_ascii_case("application/json"),
        415,
        "Ожидался JSON.",
    )?;
    let b: V = serde_json::from_slice(bytes).unwrap_or_default();
    valid(b.is_object())?;
    Ok(b)
}
fn static_file(method: &str, path: &str, bot: bool) -> Result<Response> {
    let file = if path == "/" { "/index.html" } else { path };
    let name = file.strip_prefix("/assets/").unwrap_or(&file[1..]);
    let mime = match name.rsplit_once('.').map(|x| x.1).unwrap_or("") {
        "js" => "text/javascript",
        "css" => "text/css",
        "html" => "text/html; charset=utf-8",
        "webp" => "image/webp",
        "jpg" => "image/jpeg",
        "svg" => "image/svg+xml",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "md" => "text/plain; charset=utf-8",
        _ => "",
    };
    check(
        method == "GET"
            && !mime.is_empty()
            && name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)),
        404,
        "Нет страницы.",
    )?;
    let mut data =
        fs::read(format!("dist{file}")).map_err(|_| Fault(404, "Файл не найден.".into()))?;
    if bot && file == "/index.html" {
        data = String::from_utf8(data)?
            .replacen("<html ", "<html data-telegram ", 1)
            .into_bytes()
    }
    let mut r = Response::builder().header("Content-Type", mime);
    if file.starts_with("/assets/") {
        r = r.header("cache-control", "public, max-age=31536000, immutable")
    }
    Ok(r.body(Body::from(data))?)
}
fn api(app: &App, db: &Db, method: &str, path: &str, h: &HeaderMap, b: &V) -> Result<Response> {
    let bot = app.bot();
    let secure = !app.public.is_empty();
    let name = if app.demo {
        "sidequest_demo"
    } else if secure {
        "__Host-sidequest"
    } else {
        "sidequest"
    };
    let key = sha(auth::cookie(h, name));
    let mut u = auth::session(db, &key)?;
    let mut set = None;
    if u == 0 && app.demo {
        u = 1
    }
    if (method, path) == ("POST", "/api/login") {
        let (user, secret) = auth::login(app, db, &key, b)?;
        u = user;
        set = Some(secret)
    } else if (method, path) == ("POST", "/api/logout") {
        db.execute("DELETE FROM sessions WHERE token=?", [&key])?;
        set = Some(String::new());
        u = 0
    } else if (method, path) != ("GET", "/api/state") {
        check(u > 0, 401, "Войдите снова.")?;
        match (method, path) {
            ("POST", "/api/preview") => {
                let jpeg = preview::for_web(app, db, b)?;
                return Ok(Json(STANDARD.encode(jpeg)).into_response());
            }
            ("POST", "/api/missions" | "/api/edit") => {
                missions::save(db, u, b, path == "/api/edit", bot)?;
            }
            ("POST", "/api/change") => missions::change(db, u, b)?,
            ("POST", "/api/document" | "/api/photo") => {
                missions::files(db, u, b, path == "/api/photo")?
            }
            ("POST", "/api/favorites") => settings::save_favorites(db, u, b)?,
            ("POST", "/api/places" | "/api/layout") => {
                settings::geometry(app, db, u, b, path == "/api/layout")?
            }
            ("POST", "/api/notifications") if bot => settings::save_prefs(db, u, b)?,
            ("POST", "/api/telegram") if bot => {
                if b["unlink"] == true {
                    tx(db, || {
                        db.execute("UPDATE users SET telegram=NULL WHERE id=?", [u])?;
                        db.execute(
                            "DELETE FROM sessions WHERE user=? AND token!=?",
                            params![u, key],
                        )?;
                        Ok(())
                    })?
                } else {
                    let (id, _) = auth::telegram(&b["data"], &app.token)?;
                    check(one(db,"SELECT id FROM users WHERE (id=?1 AND telegram<>?2) OR (id<>?1 AND telegram=?2)",params![u,id])?.is_null(),409,"Проверьте привязку Telegram.")?;
                    check(
                        telegram::send(app, id, "Telegram привязан к Sidequest.", None).is_ok(),
                        502,
                        "Нажмите «Старт» в чате с ботом.",
                    )?;
                    check(auth::session(db,&key)?==u&&db.execute("UPDATE OR IGNORE users SET telegram=?1 WHERE id=?2 AND (telegram IS NULL OR telegram=?1)",params![id,u])?==1,409,"Привязка изменилась.")?
                }
            }
            ("GET", path) => {
                let (kind, id) = path.rsplit_once('/').unwrap();
                let id = id.parse::<i64>().unwrap_or(-1);
                if kind == "/api/layouts" {
                    let v = settings::layout(db, Some(id))?;
                    check(!v["plan"].is_null(), 404, "План не найден.")?;
                    return Ok(Json(v).into_response());
                }
                let sql = match kind {
                    "/api/documents" => {
                        "SELECT d.name,d.content FROM documents d JOIN missions m ON m.id=d.mission WHERE d.id=?1 AND m.finished IS NULL AND (m.author=?2 OR m.assignee=?2)"
                    }
                    "/api/photos" => {
                        "SELECT '',png FROM photos JOIN missions ON mission=id WHERE mission=?1 AND finished IS NULL AND (author=?2 OR assignee=?2)"
                    }
                    _ => bail!(Fault(404, "Нет страницы.".into())),
                };
                let (filename, bytes): (String, Vec<u8>) = db
                    .query_row(sql, [id, u], |r| Ok((r.get(0)?, r.get(1)?)))
                    .optional()?
                    .ok_or_else(|| Fault(404, "Вложение недоступно.".into()))?;
                let r = Response::builder()
                    .header("content-security-policy", "default-src 'none'; sandbox");
                let r = if filename.is_empty() {
                    r.header("content-type", "image/png")
                } else {
                    let escaped = url::form_urlencoded::byte_serialize(filename.as_bytes())
                        .collect::<String>()
                        .replace('+', "%20");
                    r.header("content-type", "application/octet-stream").header(
                        "content-disposition",
                        format!("attachment; filename*=UTF-8''{escaped}"),
                    )
                };
                return Ok(r.body(Body::from(bytes))?);
            }
            _ => bail!(Fault(404, "Нет такого действия.".into())),
        }
    }
    let mut r = if u == 0 {
        Json(V::Null).into_response()
    } else {
        let prefs = settings::prefs(db, u)?;
        let (missions, frequent) = missions::all(db, u, bot && prefs["reminders"] == true)?;
        let connected =
            bot && !one(db, "SELECT telegram FROM users WHERE id=?", [u])?["telegram"].is_null();
        Json(json!({"user":u,"users":rows(db,"SELECT id,name FROM users ORDER BY id",[])?,"demo":app.demo,"connected":connected,"bot":bot,"notifications":prefs,"timeZone":app.tz.name(),"places":settings::places(db)?,"favorites":settings::favorites(db,u)?,"layout":settings::layout(db,None)?,"missions":missions,"frequent":frequent})).into_response()
    };
    if let Some(secret) = set {
        let attrs = if secure {
            "Secure; SameSite=None; Partitioned"
        } else {
            "SameSite=Lax"
        };
        let age = if secret.is_empty() { 0 } else { 2592000 };
        r.headers_mut().insert(
            "set-cookie",
            format!("{name}={secret}; HttpOnly; Path=/; Max-Age={age}; {attrs}").parse()?,
        );
    }
    Ok(r)
}

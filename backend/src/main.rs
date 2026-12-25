use anyhow::{Result, bail, ensure};
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{Request, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD as URL64},
};
use rusqlite::{Connection as Db, Params, params, types::ValueRef};
use serde_json::{Value as V, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use subtle::ConstantTimeEq;
use url::Url;
mod auth;
mod chat;
mod http;
mod metrics;
mod missions;
mod oauth;
mod preview;
mod settings;
mod telegram;
mod tools;
static DEFAULTS: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("../defaults.json")).unwrap());
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
fn env(k: &str) -> String {
    std::env::var(k).unwrap_or_default()
}
fn s(v: &V) -> &str {
    v.as_str().unwrap_or_default()
}
fn n(v: &V) -> i64 {
    v.as_i64().unwrap_or_default()
}
fn list(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn parse(v: &V) -> Result<V> {
    Ok(serde_json::from_str(s(v))?)
}
fn merge(v: &mut V, add: &V) {
    if let (Some(a), Some(b)) = (v.as_object_mut(), add.as_object()) {
        a.extend(b.clone())
    }
}
fn remove(v: &mut V, k: &str) -> V {
    v.as_object_mut()
        .and_then(|o| o.remove(k))
        .unwrap_or_default()
}
fn random() -> String {
    hex::encode(rand::random::<[u8; 32]>())
}
fn sha(t: &str) -> String {
    hex::encode(Sha256::digest(t.as_bytes()))
}
fn mac(key: &[u8], msg: &str) -> Vec<u8> {
    use hmac::Mac;
    let mut h = hmac::Hmac::<Sha256>::new_from_slice(key).unwrap();
    h.update(msg.as_bytes());
    h.finalize().into_bytes().to_vec()
}
fn eq(a: &str, b: &str) -> bool {
    a.as_bytes().ct_eq(b.as_bytes()).into()
}
#[derive(Debug)]
struct Fault(u16, String);
impl std::fmt::Display for Fault {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.1)
    }
}
impl std::error::Error for Fault {}
fn check(ok: bool, status: u16, msg: &str) -> Result<()> {
    if !ok {
        bail!(Fault(status, msg.into()))
    }
    Ok(())
}
fn valid(ok: bool) -> Result<()> {
    check(ok, 400, "Проверьте данные миссии.")
}
fn text(v: &V, max: usize) -> Result<&str> {
    let t = s(v).trim();
    valid(!t.is_empty() && t.encode_utf16().count() <= max)?;
    Ok(t)
}
fn rows(db: &Db, sql: &str, args: impl Params) -> Result<Vec<V>> {
    let mut stmt = db.prepare(sql)?;
    let cols: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
    let mut out = vec![];
    let mut rs = stmt.query(args)?;
    while let Some(row) = rs.next()? {
        let mut v = json!({});
        for (i, c) in cols.iter().enumerate() {
            v[c] = match row.get_ref(i)? {
                ValueRef::Null => V::Null,
                ValueRef::Integer(x) => json!(x),
                ValueRef::Real(x) => json!(x),
                ValueRef::Text(x) => json!(std::str::from_utf8(x)?),
                ValueRef::Blob(_) => bail!("unexpected blob"),
            }
        }
        out.push(v)
    }
    Ok(out)
}
fn one(db: &Db, sql: &str, args: impl Params) -> Result<V> {
    Ok(rows(db, sql, args)?.into_iter().next().unwrap_or_default())
}
fn tx<T>(db: &Db, f: impl FnOnce() -> Result<T>) -> Result<T> {
    if !db.is_autocommit() {
        return f();
    }
    let t = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)?;
    let result = f()?;
    t.commit()?;
    Ok(result)
}
fn header<'a>(h: &'a HeaderMap, k: &str) -> &'a str {
    h.get(k).and_then(|v| v.to_str().ok()).unwrap_or_default()
}
fn json_response(status: u16, v: V) -> Response {
    (StatusCode::from_u16(status).unwrap(), Json(v)).into_response()
}
struct App {
    file: PathBuf,
    geometry: PathBuf,
    public: String,
    token: String,
    demo: bool,
    tz: chrono_tz::Tz,
    pending: Mutex<HashMap<String, V>>,
    rates: Mutex<HashMap<String, (i64, usize)>>,
    dialogs: [Mutex<()>; 2],
}
impl App {
    fn db(&self) -> Result<Db> {
        let db = Db::open(&self.file)?;
        db.execute_batch(
            "PRAGMA foreign_keys=ON;PRAGMA secure_delete=ON;PRAGMA busy_timeout=5000;",
        )?;
        Ok(db)
    }
    fn bot(&self) -> bool {
        !self.token.is_empty()
    }
    fn limit(&self, key: &str, count: usize) -> Result<()> {
        let mut r = self.rates.lock().unwrap();
        let at = now();
        r.retain(|_, (end, _)| *end > at);
        let e = r.entry(key.to_string()).or_insert((at + 60000, 0));
        e.1 += 1;
        check(
            e.1 <= count,
            429,
            "Слишком много попыток. Попробуйте через минуту.",
        )
    }
}
fn main() -> Result<()> {
    let _ = dotenvy::dotenv();
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    let demo = args.first().is_some_and(|a| a == "--demo");
    let local = demo || args.first().is_some_and(|a| a == "--local");
    let tmp = if demo {
        Some(tempfile::tempdir()?)
    } else {
        None
    };
    let file = if let Some(d) = &tmp {
        d.path().join("demo.sqlite")
    } else {
        std::env::var("DB_FILE")
            .unwrap_or("data/sidequest.sqlite".into())
            .into()
    };
    let dir = file.parent().unwrap();
    if !args.first().is_some_and(|x| x == "check-ai") {
        fs::create_dir_all(dir)?;
    }
    let geometry = std::env::var_os("GEOMETRY_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            if demo {
                "data/demo/geometry".into()
            } else {
                dir.join("geometry")
            }
        })
        .join("home.json");
    let mut public = String::new();
    let mut token = String::new();
    if !local {
        token = telegram::token()?;
        public = env("PUBLIC_URL").trim_end_matches('/').into();
        if !public.is_empty() || !token.is_empty() {
            let u = Url::parse(&public)?;
            ensure!(
                u.scheme() == "https" && u.origin().ascii_serialization() == public,
                "PUBLIC_URL должен быть HTTPS origin"
            );
        }
    }
    let app = Arc::new(App {
        file,
        geometry,
        public,
        token,
        demo,
        tz: std::env::var("TZ")
            .unwrap_or("Europe/Moscow".into())
            .parse()?,
        pending: Default::default(),
        rates: Default::default(),
        dialogs: Default::default(),
    });
    if args.first().is_some_and(|x| x == "check-ai") {
        return chat::check_provider(&app);
    }
    let db = app.db()?;
    db.execute_batch(include_str!("../schema.sql"))?;
    match args.first().map(String::as_str) {
        Some("backup") => {
            ensure!(args.len() == 2, "backup FILE");
            db.execute("VACUUM INTO ?", [&args[1]])?;
            return Ok(());
        }
        Some("account") => return auth::account(&db, &args[1..]),
        Some("webhook") => return telegram::webhook(&app, &args[1..]),
        Some("--demo" | "--local") | None => (),
        _ => bail!("unknown command"),
    }
    preview::migrate_cache(&db)?;
    if demo {
        settings::seed(&db, &app)?
    }
    let host = if local {
        "127.0.0.1".into()
    } else {
        std::env::var("HOST").unwrap_or("127.0.0.1".into())
    };
    let port = std::env::var("PORT")
        .unwrap_or(if demo { "4173" } else { "3000" }.into())
        .parse::<u16>()?;
    if !local {
        metrics::start(&app, &host)?
    }
    if app.bot() {
        let a = app.clone();
        std::thread::spawn(move || {
            loop {
                if telegram::notify(&a).is_err() {
                    eprintln!("Ошибка уведомления")
                }
                std::thread::sleep(Duration::from_secs(15));
            }
        });
    }
    tokio::runtime::Runtime::new()?.block_on(async move {
        let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await?;
        println!("Sidequest http://{}", listener.local_addr()?);
        axum::serve(
            listener,
            Router::new().fallback(http::handle).with_state(app),
        )
        .with_graceful_shutdown(async {
            if let Ok(mut sig) =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            {
                sig.recv().await;
            }
        })
        .await?;
        Ok(())
    })
}

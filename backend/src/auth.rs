use super::*;
fn derive(password: &str, salt: &str) -> Result<String> {
    let mut out = [0u8; 64];
    let params = scrypt::Params::new(15, 8, 3, 64).unwrap();
    scrypt::scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut out)
        .map_err(|_| anyhow::anyhow!("scrypt"))?;
    Ok(hex::encode(out))
}
pub fn account(db: &Db, args: &[String]) -> Result<()> {
    use std::io::IsTerminal;
    ensure!(
        args.len() >= 2 && matches!(args[0].as_str(), "add" | "reset"),
        "account add LOGIN NAME | account reset LOGIN"
    );
    let login = &args[1];
    let name = args.get(2).unwrap_or(login).trim();
    valid(
        regex::Regex::new(r"^[\p{L}0-9_.-]{1,32}$")?.is_match(login)
            && !name.is_empty()
            && name.encode_utf16().count() <= 32,
    )?;
    let password = if std::io::stdin().is_terminal() {
        let p = rpassword::prompt_password("Пароль: ")?;
        ensure!(
            p == rpassword::prompt_password("Повторите пароль: ")?,
            "Пароли различаются"
        );
        p
    } else {
        let mut p = String::new();
        std::io::stdin().read_line(&mut p)?;
        p.trim_end_matches(['\n', '\r']).to_owned()
    };
    ensure!(
        (8..=256).contains(&password.encode_utf16().count()),
        "Пароль от 8 до 256 символов"
    );
    let salt = &random()[..32];
    let encoded = format!("{salt}:{}", derive(&password, salt)?);
    tx(db, || {
        if args[0] == "reset" {
            check(
                db.execute(
                    "UPDATE users SET password=?,telegram=NULL WHERE login=?",
                    params![encoded, login],
                )? == 1,
                400,
                "Логин не найден.",
            )?;
            db.execute(
                "DELETE FROM sessions WHERE user=(SELECT id FROM users WHERE login=?)",
                [login],
            )?;
        } else {
            db.execute(
                "INSERT INTO users(login,name,password) VALUES(?,?,?)",
                params![login, name, encoded],
            )?;
        }
        Ok(())
    })
}
pub fn authenticate(app: &App, db: &Db, b: &V) -> Result<i64> {
    app.limit("login", 10)?;
    valid(b["password"].is_string() && s(&b["password"]).encode_utf16().count() <= 256)?;
    let row = one(
        db,
        "SELECT id,password FROM users WHERE login=?",
        [text(&b["login"], 32)?],
    )?;
    let (salt, expected) = s(&row["password"])
        .split_once(':')
        .unwrap_or(("missing", ""));
    check(
        eq(&derive(s(&b["password"]), salt)?, expected)
            && !row.is_null()
            && !one(
                db,
                "SELECT id FROM users WHERE id=? AND password=?",
                params![row["id"], s(&row["password"])],
            )?
            .is_null(),
        401,
        "Неверный логин или пароль.",
    )?;
    Ok(n(&row["id"]))
}
pub fn telegram(data: &V, token: &str) -> Result<(i64, String)> {
    let mut params = std::collections::BTreeMap::new();
    for (k, v) in url::form_urlencoded::parse(s(data).as_bytes()) {
        valid(params.insert(k, v).is_none())?
    }
    let sig = params.remove("hash").unwrap_or_default();
    let payload = params
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("\n");
    check(
        !token.is_empty()
            && eq(
                &hex::encode(mac(&mac(b"WebAppData", token), &payload)),
                &sig,
            ),
        403,
        "Откройте приложение через меню бота.",
    )?;
    let date = params
        .get("auth_date")
        .and_then(|d| d.parse::<i64>().ok())
        .unwrap_or_default();
    check(
        (now() / 1000 - 599..=now() / 1000 + 30).contains(&date),
        403,
        "Откройте приложение заново через Telegram.",
    )?;
    let user: V = serde_json::from_str(params.get("user").map(|v| v.as_ref()).unwrap_or("null"))?;
    let id = n(&user["id"]);
    valid(id > 0)?;
    Ok((id, sha(&sig)))
}
pub fn cookie<'a>(h: &'a HeaderMap, name: &str) -> &'a str {
    header(h, "cookie")
        .split(';')
        .filter_map(|x| x.trim().split_once('='))
        .find(|p| p.0 == name)
        .map(|p| p.1)
        .unwrap_or_default()
}
pub fn session(db: &Db, key: &str) -> Result<i64> {
    Ok(n(&one(
        db,
        "SELECT user FROM sessions WHERE token=? AND expires>?",
        params![key, now()],
    )?["user"]))
}
pub fn login(app: &App, db: &Db, key: &str, b: &V) -> Result<(i64, String)> {
    let tg = if app.bot() && !b["telegram"].is_null() {
        Some(telegram(&b["telegram"], &app.token)?)
    } else {
        None
    };
    let user = if app.demo {
        let u = n(&b["user"]);
        valid(matches!(u, 1 | 2))?;
        u
    } else if let Some((id, _)) = &tg
        && b.get("login").is_none()
        && b.get("password").is_none()
    {
        n(&one(db, "SELECT id FROM users WHERE telegram=?", [id])?["id"])
    } else {
        authenticate(app, db, b)?
    };
    tx(db, || {
        if let Some((id, sig)) = tg
            && user > 0
        {
            let old = one(db, "SELECT telegram FROM users WHERE id=?", [user])?;
            check(
                old["telegram"].is_null() || old["telegram"] == id,
                409,
                "Сначала отвяжите другой Telegram.",
            )?;
            db.execute("DELETE FROM telegram_logins WHERE expires<=?", [now()])?;
            check(
                db.execute(
                    "INSERT OR IGNORE INTO telegram_logins VALUES(?,?)",
                    params![sig, now() + 660000],
                )? == 1
                    || old["telegram"] == id && session(db, key)? == user,
                403,
                "Откройте приложение заново через Telegram.",
            )?;
            check(
                db.execute(
                    "UPDATE OR IGNORE users SET telegram=? WHERE id=?",
                    params![id, user],
                )? == 1,
                409,
                "Этот Telegram уже привязан.",
            )?;
        }
        db.execute(
            "DELETE FROM sessions WHERE token=? OR expires<=?",
            params![key, now()],
        )?;
        if user == 0 {
            return Ok((0, String::new()));
        }
        let secret = random();
        db.execute(
            "INSERT INTO sessions VALUES(?,?,?)",
            params![sha(&secret), user, now() + 2592000000],
        )?;
        Ok((user, secret))
    })
}
#[test]
fn legacy_password() {
    assert_eq!(
        derive("test-fixture", "demo-salt").unwrap(),
        "32576b3242bdc356f961187c79026f3ad4e0a59dbdfed6cd62edc6df71e7565e51a557d67fb59d0620e422ab27f7c751753e3228b1b93993b18c06df88dea4f0"
    );
}

use super::*;
use tools::SCOPES;
const METHODS: [&str; 3] = ["none", "client_secret_basic", "client_secret_post"];
const COOKIE: &str = "__Host-sidequest-oauth";
fn hash(t: &str) -> String {
    URL64.encode(Sha256::digest(t.as_bytes()))
}
fn secret() -> String {
    URL64.encode(rand::random::<[u8; 32]>())
}
fn require(ok: bool, msg: &str) -> Result<()> {
    check(ok, 400, msg)
}
fn form(txt: &str) -> Result<V> {
    let mut obj = json!({});
    require(txt.len() <= 16384, "invalid_request")?;
    for (k, v) in url::form_urlencoded::parse(txt.as_bytes()) {
        require(obj.get(k.as_ref()).is_none(), "invalid_request")?;
        obj[k.as_ref()] = json!(v)
    }
    Ok(obj)
}
fn scope(v: &V) -> Result<String> {
    let t = v
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| SCOPES.join(" "));
    let parts = t.split_ascii_whitespace().collect::<Vec<_>>();
    require(
        parts.iter().any(|k| SCOPES.contains(k))
            && parts
                .iter()
                .all(|k| SCOPES.contains(k) || *k == "offline_access"),
        "invalid_scope",
    )?;
    Ok(parts.join(" "))
}
fn redirect_uri(v: &V) -> bool {
    let t = s(v);
    let Ok(u) = Url::parse(t) else { return false };
    t.len() <= 2048
        && !t.contains(['#', '\\'])
        && !t.contains(char::is_whitespace)
        && u.username().is_empty()
        && u.password().is_none()
        && (u.scheme() == "https"
            || u.scheme() == "http"
                && matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
        && !u
            .query_pairs()
            .any(|(k, _)| matches!(k.as_ref(), "code" | "iss" | "state" | "error"))
}
// RFC 8252 §7.3. Keep the original path and query byte-for-byte, including escapes.
fn loopback(uri: &str) -> Option<(&str, &str)> {
    let rest = uri.strip_prefix("http://")?;
    let boundary = rest.find(['/', '?']).unwrap_or(rest.len());
    let (authority, suffix) = rest.split_at(boundary);
    for host in ["127.0.0.1", "[::1]", "localhost"] {
        if authority == host
            || authority
                .strip_prefix(host)
                .and_then(|p| p.strip_prefix(':'))
                .is_some_and(|p| {
                    p.bytes().all(|c| c.is_ascii_digit()) && p.parse::<u16>().is_ok_and(|n| n > 0)
                })
        {
            return Some((host, suffix));
        }
    }
    None
}

fn matches_redirect(registered: &[V], requested: &V) -> bool {
    if registered.contains(requested) {
        return true;
    }
    let Some(target) = loopback(s(requested)) else {
        return false;
    };
    redirect_uri(requested) && registered.iter().any(|r| loopback(s(r)) == Some(target))
}

fn metadata(b: &V, doc: bool) -> Result<V> {
    let redirects = list(&b["redirect_uris"]);
    require(
        (1..=16).contains(&redirects.len()) && redirects.iter().all(redirect_uri),
        "invalid_redirect_uri",
    )?;
    let mut m = json!({"client_name":"MCP client","redirect_uris":redirects,"grant_types":["authorization_code"],"response_types":["code"],"token_endpoint_auth_method":if doc{"none"}else{"client_secret_basic"}});
    for k in [
        "client_name",
        "grant_types",
        "response_types",
        "token_endpoint_auth_method",
    ] {
        if let Some(v) = b.get(k) {
            m[k] = v.clone()
        }
    }
    let name = s(&m["client_name"]);
    require(
        (!doc || b["client_name"].is_string())
            && !name.trim().is_empty()
            && name.chars().count() <= 100
            && !regex::Regex::new(r"[\p{Cc}\p{Cf}]")?.is_match(name)
            && list(&m["grant_types"]).contains(&json!("authorization_code"))
            && list(&m["response_types"]).contains(&json!("code")),
        "invalid_client_metadata",
    )?;
    if doc {
        if b.get("token_endpoint_auth_methods_supported").is_some() {
            require(
                list(&b["token_endpoint_auth_methods_supported"]).contains(&json!("none")),
                "invalid_client_metadata",
            )?;
            m["token_endpoint_auth_method"] = json!("none")
        }
        require(
            m["token_endpoint_auth_method"] == "none",
            "invalid_client_metadata",
        )?;
    } else {
        require(
            list(&m["grant_types"])
                .iter()
                .all(|g| g == "authorization_code" || g == "refresh_token")
                && m["response_types"] == json!(["code"])
                && METHODS.contains(&s(&m["token_endpoint_auth_method"])),
            "invalid_client_metadata",
        )?
    }
    Ok(m)
}
fn document(id: &str) -> Result<V> {
    use std::{
        io::Read,
        net::{IpAddr, ToSocketAddrs},
    };
    let u = Url::parse(id)?;
    let host = u.domain().unwrap_or_default();
    ensure!(
        u.scheme() == "https"
            && id.len() <= 2048
            && u.as_str() == id
            && u.path() != "/"
            && host.contains('.')
            && u.username().is_empty()
            && u.password().is_none()
            && u.port().is_none()
            && u.fragment().is_none()
    );
    let addr = (host, 443)
        .to_socket_addrs()?
        .find(|a| a.is_ipv4())
        .ok_or_else(|| anyhow::anyhow!("no address"))?;
    let IpAddr::V4(ip) = addr.ip() else {
        bail!("invalid host")
    };
    ensure!(public_ip(ip));
    let res = reqwest::blocking::Client::builder()
        .no_proxy()
        .resolve(host, addr)
        .timeout(Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::none())
        .build()?
        .get(id)
        .header("accept", "application/json")
        .send()?;
    ensure!(
        res.status() == 200
            && header(res.headers(), "content-type").split(';').next() == Some("application/json")
    );
    let mut buf = vec![];
    res.take(32769).read_to_end(&mut buf)?;
    ensure!(buf.len() <= 32768);
    let d: V = serde_json::from_slice(&buf)?;
    document_fields(id, &d)
}
fn document_fields(id: &str, d: &V) -> Result<V> {
    ensure!(d["client_id"] == id);
    metadata(d, true)
}
fn authenticate(db: &Db, h: &HeaderMap, b: &V) -> Result<String> {
    let mut id = s(&b["client_id"]).to_string();
    let mut key = s(&b["client_secret"]).to_string();
    let mut method = if b.get("client_secret").is_none() {
        "none"
    } else {
        "client_secret_post"
    };
    if h.contains_key("authorization") {
        let auth = header(h, "authorization")
            .split_once(' ')
            .unwrap_or_default();
        let raw =
            String::from_utf8(STANDARD.decode(auth.1).unwrap_or_default()).unwrap_or_default();
        let pair = raw.split_once(':').unwrap_or_default();
        check(
            auth.0.eq_ignore_ascii_case("Basic")
                && method == "none"
                && (id.is_empty() || id == pair.0),
            401,
            "invalid_client",
        )?;
        id = pair.0.into();
        key = pair.1.into();
        method = "client_secret_basic"
    }
    if id.starts_with("https://") && method == "none" {
        return Ok(id);
    }
    let row = one(db, "SELECT * FROM oauth_clients WHERE id=?", [&id])?;
    check(
        !row.is_null()
            && parse(&row["metadata"])?["token_endpoint_auth_method"] == method
            && (method == "none" || eq(s(&row["secret"]), &hash(&key))),
        401,
        "invalid_client",
    )?;
    Ok(id)
}
fn exchange(db: &Db, id: &str, resource: &str, b: &V) -> Result<V> {
    let refresh = b["grant_type"] == "refresh_token";
    require(
        refresh || b["grant_type"] == "authorization_code",
        "unsupported_grant_type",
    )?;
    let digest = hash(s(&b[if refresh { "refresh_token" } else { "code" }]));
    let out = tx(db, || {
        let row = one(
            db,
            if refresh {
                "SELECT g.*,r.used FROM oauth_refresh r JOIN oauth_grants g ON g.code=r.grant_id WHERE r.token=?"
            } else {
                "SELECT * FROM oauth_grants WHERE code=?"
            },
            [&digest],
        )?;
        let at = now();
        require(
            row["client"] == id && row["resource"] == resource && n(&row["expires"]) > at,
            "invalid_grant",
        )?;
        if !refresh {
            let verifier = s(&b["code_verifier"]);
            require(
                row["redirect"] == b["redirect_uri"]
                    && regex::Regex::new(r"^[A-Za-z0-9._~-]{43,128}$")?.is_match(verifier)
                    && row["challenge"] == hash(verifier),
                "invalid_grant",
            )?
        }
        if row["used"] == 1 || !refresh && !row["access"].is_null() {
            db.execute("DELETE FROM oauth_grants WHERE code=?", [s(&row["code"])])?;
            return Ok(V::Null);
        }
        let mut selected = s(&row["scope"]).to_string();
        if b.get("scope").is_some() {
            let requested = scope(&b["scope"])?;
            require(
                requested
                    .split_whitespace()
                    .all(|t| selected.split_whitespace().any(|x| x == t)),
                "invalid_scope",
            )?;
            selected = requested
        }
        if refresh {
            db.execute("UPDATE oauth_refresh SET used=1 WHERE token=?", [&digest])?;
        }
        let renew = row["renewable"] == 1;
        let end = if refresh {
            n(&row["expires"])
        } else if renew {
            at + 2592000000
        } else {
            at + 900000
        };
        let ttl = ((end - at) / 1000).min(900);
        let access = secret();
        db.execute(
            "UPDATE oauth_grants SET access=?,access_expires=?,expires=?,scope=? WHERE code=?",
            params![
                hash(&access),
                at + ttl * 1000,
                end,
                selected,
                s(&row["code"])
            ],
        )?;
        let mut v =
            json!({"access_token":access,"expires_in":ttl,"token_type":"Bearer","scope":selected});
        if renew {
            let token = secret();
            db.execute(
                "INSERT INTO oauth_refresh VALUES(?,?,0)",
                params![hash(&token), s(&row["code"])],
            )?;
            v["refresh_token"] = json!(token)
        }
        Ok(v)
    })?;
    require(!out.is_null(), "invalid_grant")?;
    Ok(out)
}
pub fn route(
    app: &App,
    db: &Db,
    method: &str,
    path: &str,
    query: &str,
    h: &HeaderMap,
    bytes: &[u8],
) -> Result<Response> {
    let issuer = &app.public;
    let resource = format!("{issuer}/mcp");
    let post = method == "POST";
    let get = method == "GET";
    if path == "/mcp" {
        check(
            !h.contains_key("origin") || header(h, "origin") == issuer,
            403,
            "invalid_origin",
        )?;
        let (kind, key) = header(h, "authorization")
            .split_once(' ')
            .unwrap_or_default();
        let g = one(
            db,
            "SELECT user,client,scope FROM oauth_grants WHERE access=? AND resource=? AND access_expires>?",
            params![hash(key), resource, now()],
        )?;
        if !kind.eq_ignore_ascii_case("Bearer")
            || g.is_null()
            || url::form_urlencoded::parse(query.as_bytes()).any(|(k, _)| k == "access_token")
        {
            let mut r = json_response(401, json!({"error":"invalid_token"}));
            let extra = if h.contains_key("authorization") {
                ", error=\"invalid_token\""
            } else {
                ""
            };
            r.headers_mut().insert("www-authenticate",format!("Bearer resource_metadata=\"{issuer}/.well-known/oauth-protected-resource/mcp\", scope=\"{}\"{extra}",SCOPES.join(" ")).parse()?);
            return Ok(r);
        }
        if !post {
            return Ok((StatusCode::METHOD_NOT_ALLOWED, [("allow", "POST")]).into_response());
        }
        let session = tools::Session {
            app,
            db,
            user: n(&g["user"]),
            client: s(&g["client"]),
            scope: s(&g["scope"]),
        };
        return tools::rpc(&session, h, &http::body_json(h, bytes)?);
    }
    if get
        && matches!(
            path,
            "/.well-known/oauth-protected-resource/mcp" | "/.well-known/oauth-protected-resource"
        )
    {
        return Ok(Json(json!({"resource":resource,"authorization_servers":[issuer],"scopes_supported":SCOPES,"bearer_methods_supported":["header"],"resource_name":"Sidequest"})).into_response());
    }
    if get && path == "/.well-known/oauth-authorization-server" {
        let mut scopes = SCOPES.to_vec();
        scopes.push("offline_access");
        return Ok(Json(json!({"issuer":issuer,"authorization_endpoint":format!("{issuer}/oauth/authorize"),"token_endpoint":format!("{issuer}/oauth/token"),"registration_endpoint":format!("{issuer}/oauth/register"),"revocation_endpoint":format!("{issuer}/oauth/revoke"),"response_types_supported":["code"],"grant_types_supported":["authorization_code","refresh_token"],"token_endpoint_auth_methods_supported":METHODS,"revocation_endpoint_auth_methods_supported":METHODS,"code_challenge_methods_supported":["S256"],"scopes_supported":scopes,"authorization_response_iss_parameter_supported":true,"client_id_metadata_document_supported":true})).into_response());
    }
    if post && path == "/oauth/register" {
        app.limit("register", 30)?;
        require(bytes.len() <= 16384, "invalid_client_metadata")?;
        let mut m = metadata(&http::body_json(h, bytes)?, false)?;
        let id = secret();
        let key = (m["token_endpoint_auth_method"] != "none").then(secret);
        db.execute("DELETE FROM oauth_grants WHERE expires<=?", [now()])?;
        db.execute("DELETE FROM oauth_clients WHERE created<? AND NOT EXISTS(SELECT 1 FROM oauth_grants WHERE client=oauth_clients.id)",[now()-7776000000])?;
        check(
            n(&one(db, "SELECT count(*) n FROM oauth_clients", [])?["n"]) < 2000,
            429,
            "temporarily_unavailable",
        )?;
        db.execute(
            "INSERT INTO oauth_clients VALUES(?,?,?,?)",
            params![id, m.to_string(), key.as_deref().map(hash), now()],
        )?;
        m["client_id"] = json!(id);
        m["client_id_issued_at"] = json!(now() / 1000);
        if let Some(k) = key {
            m["client_secret"] = json!(k);
            m["client_secret_expires_at"] = json!(0)
        }
        return Ok(json_response(201, m));
    }
    let mut b = if post {
        require(
            header(h, "content-type").split(';').next()
                == Some("application/x-www-form-urlencoded"),
            "invalid_request",
        )?;
        form(std::str::from_utf8(bytes).unwrap_or_default())?
    } else {
        form(query)?
    };
    if post && matches!(path, "/oauth/token" | "/oauth/revoke") {
        let id = authenticate(db, h, &b)?;
        if path == "/oauth/revoke" {
            require(!s(&b["token"]).is_empty(), "invalid_request")?;
            db.execute("DELETE FROM oauth_grants WHERE client=?1 AND (access=?2 OR code IN (SELECT grant_id FROM oauth_refresh WHERE token=?2))",params![id,hash(s(&b["token"]))])?;
            return Ok(Json(json!({})).into_response());
        }
        require(
            b["resource"].is_null() || b["resource"] == resource,
            "invalid_target",
        )?;
        return Ok(Json(exchange(db, &id, &resource, &b)?).into_response());
    }
    check(
        matches!(path, "/oauth/authorize" | "/oauth/access"),
        404,
        "not_found",
    )?;
    let access = path == "/oauth/access";
    if get {
        let mut title = "Отозвать доступ всех MCP-клиентов".to_owned();
        if !access {
            require(
                b["response_type"] == "code"
                    && (b["resource"].is_null() || b["resource"] == resource)
                    && b["code_challenge_method"] == "S256"
                    && regex::Regex::new("^[a-zA-Z0-9_-]{43}$")?.is_match(s(&b["code_challenge"]))
                    && s(&b["state"]).len() <= 2048,
                "invalid_request",
            )?;
            let id = s(&b["client_id"]);
            let m = if id.starts_with("https://") {
                app.limit("cimd", 30)?;
                document(id).map_err(|_| Fault(400, "invalid_client".into()))?
            } else {
                let row = one(db, "SELECT metadata FROM oauth_clients WHERE id=?", [id])?;
                require(!row.is_null(), "invalid_client")?;
                parse(&row["metadata"])?
            };
            require(
                matches_redirect(list(&m["redirect_uris"]), &b["redirect_uri"]),
                "invalid_redirect_uri",
            )?;
            let selected = scope(&b["scope"])?;
            let uri = Url::parse(s(&b["redirect_uri"]))?;
            title = format!(
                "{} · {}<br>{}",
                escape(s(&m["client_name"])),
                escape(&uri.origin().ascii_serialization()),
                selected
                    .split_whitespace()
                    .map(|k| match k {
                        "missions:create" => "Создание",
                        "missions:read" => "Поиск и чтение",
                        "missions:edit" => "Редактирование",
                        "missions:finish" => "Выполнение",
                        _ => "Фоновый доступ",
                    })
                    .collect::<Vec<_>>()
                    .join(", ")
            );
            b["scope"] = json!(selected);
            b["renew"] = json!(list(&m["grant_types"]).contains(&json!("refresh_token")));
        }
        let nonce = secret();
        let browser = secret();
        let mut pending = app.pending.lock().unwrap();
        pending.retain(|_, r| n(&r["expires"]) > now());
        check(pending.len() < 256, 429, "temporarily_unavailable")?;
        pending.insert(
            nonce.clone(),
            json!({"browser":hash(&browser),"request":b,"path":path,"expires":now()+600000}),
        );
        let mut r = html(&format!(
            r#"<h1>Sidequest</h1><p>{title}</p><form method="post"><input type="hidden" name="nonce" value="{nonce}"><input placeholder="Логин" autocomplete="username" name="login" required><input type="password" placeholder="Пароль" autocomplete="current-password" name="password" required><button name="decision" value="allow">Подтвердить</button><button name="decision" value="deny" formnovalidate>Отмена</button></form>"#
        ));
        r.headers_mut().insert(
            "set-cookie",
            format!("{COOKIE}={browser}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600")
                .parse()?,
        );
        return Ok(r);
    }
    check(
        post && header(h, "origin") == issuer,
        403,
        "invalid_request",
    )?;
    let nonce = s(&b["nonce"]);
    let cookie = auth::cookie(h, COOKIE);
    let state = app
        .pending
        .lock()
        .unwrap()
        .get(nonce)
        .cloned()
        .unwrap_or_default();
    check(
        state["path"] == path && state["browser"] == hash(cookie) && n(&state["expires"]) > now(),
        403,
        "invalid_request",
    )?;
    require(
        matches!(s(&b["decision"]), "allow" | "deny"),
        "invalid_request",
    )?;
    let u = if b["decision"] == "allow" {
        auth::authenticate(app, db, &b)?
    } else {
        0
    };
    check(
        app.pending.lock().unwrap().remove(nonce).is_some() && n(&state["expires"]) > now(),
        403,
        "invalid_request",
    )?;
    if access {
        if u > 0 {
            db.execute("DELETE FROM oauth_grants WHERE user=?", [u])?;
        }
        return Ok(html(if u > 0 {
            "Доступ отозван"
        } else {
            "Без изменений"
        }));
    }
    let q = &state["request"];
    let mut url = Url::parse(s(&q["redirect_uri"]))?;
    if let Some(v) = q["state"].as_str() {
        url.query_pairs_mut().append_pair("state", v);
    }
    url.query_pairs_mut().append_pair("iss", issuer);
    if u > 0 {
        let code = secret();
        db.execute("INSERT INTO oauth_grants(code,client,user,resource,redirect,challenge,scope,renewable,expires) VALUES(?,?,?,?,?,?,?,?,?)",params![hash(&code),s(&q["client_id"]),u,resource,s(&q["redirect_uri"]),s(&q["code_challenge"]),s(&q["scope"]),q["renew"]==true,now()+60000])?;
        url.query_pairs_mut().append_pair("code", &code);
    } else {
        url.query_pairs_mut().append_pair("error", "access_denied");
    }
    Ok((
        StatusCode::SEE_OTHER,
        [
            ("location", url.as_str()),
            ("referrer-policy", "no-referrer"),
            (
                "content-security-policy",
                "default-src 'none'; frame-ancestors 'none'",
            ),
        ],
    )
        .into_response())
}
fn escape(t: &str) -> String {
    t.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
fn html(content: &str) -> Response {
    ([("content-security-policy","default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"),("referrer-policy","same-origin")],axum::response::Html(format!(r#"<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sidequest</title><style>body{{margin:10vh auto;max-width:24rem;padding:1rem;background:#181826;color:white;font:18px system-ui}}input,button{{display:block;box-sizing:border-box;width:100%;margin:12px 0;padding:14px;font:inherit;border:0}}button{{background:#ff65a0;font-weight:bold}}button:last-child{{background:#ddd}}</style>{content}</html>"#))).into_response()
}

fn public_ip(ip: std::net::Ipv4Addr) -> bool {
    !matches!(
        ip.octets(),
        [0 | 10 | 127 | 224..=255, ..]
            | [100, 64..=127, ..]
            | [169, 254, ..]
            | [172, 16..=31, ..]
            | [192, 0, 0 | 2, _]
            | [192, 88, 99, _]
            | [192, 168, ..]
            | [198, 18 | 19, ..]
            | [198, 51, 100, _]
            | [203, 0, 113, _]
    )
}
#[test]
fn public_cimd() {
    let id = "https://agent.example.org/client.json";
    let mut doc = json!({"client_id":id,"client_name":"Agent","redirect_uris":["https://agent.example.org/return"],"token_endpoint_auth_method":"private_key_jwt","token_endpoint_auth_methods_supported":["none","private_key_jwt"],"grant_types":["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:jwt-bearer"]});
    assert_eq!(
        document_fields(id, &doc).unwrap()["token_endpoint_auth_method"],
        "none"
    );
    assert!(document_fields("https://other.example.org/client.json", &doc).is_err());
    doc["token_endpoint_auth_methods_supported"] = json!(["private_key_jwt"]);
    assert!(document_fields(id, &doc).is_err());
    for ip in [
        "127.0.0.1",
        "169.254.169.254",
        "10.0.0.1",
        "192.168.1.1",
        "100.65.1.1",
    ] {
        assert!(!public_ip(ip.parse().unwrap()))
    }
    assert!(public_ip("93.184.216.34".parse().unwrap()))
}

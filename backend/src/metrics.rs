use super::*;
use std::{
    cell::RefCell,
    collections::BTreeMap,
    sync::{OnceLock, mpsc},
};
type Counts = BTreeMap<String, f64>;
#[derive(Default)]
struct Stats {
    counters: Counts,
    ai: Counts,
    models: HashSet<String>,
    key: String,
    errors: u64,
    dropped: u64,
}
struct Monitor {
    stats: Mutex<Stats>,
    file: PathBuf,
    export: Option<mpsc::SyncSender<V>>,
    started: i64,
}
static MON: OnceLock<Monitor> = OnceLock::new();
thread_local! {static TRACE:RefCell<Option<(String,String,Vec<V>)>>=const{RefCell::new(None)};}
fn counter(c: &mut Counts, key: String, x: f64) {
    *c.entry(key).or_default() += x
}
fn model(data: &V) -> &str {
    static SAFE: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"^[A-Za-z0-9][A-Za-z0-9_:./-]{0,119}$").unwrap());
    let m = s(&data["model"]);
    if SAFE.is_match(m)
        && !["sk-", "ghp_", "github_pat_", "ghs_", "gho_", "ghu_", "ghr_"]
            .iter()
            .any(|k| m.to_lowercase().starts_with(k))
        && !m.starts_with(char::is_numeric)
    {
        m
    } else {
        "unknown"
    }
}
fn usage(d: &V) -> Vec<(&'static str, f64)> {
    let u = &d["usage"];
    let input = u
        .get("prompt_tokens_details")
        .unwrap_or(&u["input_tokens_details"]);
    let output = u
        .get("completion_tokens_details")
        .unwrap_or(&u["output_tokens_details"]);
    [
        (
            "input",
            u.get("prompt_tokens").unwrap_or(&u["input_tokens"]),
        ),
        (
            "output",
            u.get("completion_tokens").unwrap_or(&u["output_tokens"]),
        ),
        ("cache_read", &input["cached_tokens"]),
        ("cache_write", &input["cache_write_tokens"]),
        ("audio_input", &input["audio_tokens"]),
        ("audio_output", &output["audio_tokens"]),
        ("reasoning", &output["reasoning_tokens"]),
    ]
    .into_iter()
    .filter_map(|(k, v)| v.as_u64().map(|x| (k, x as f64)))
    .collect()
}
fn update(
    st: &mut Stats,
    name: &str,
    result: &str,
    elapsed: f64,
    data: &V,
    router: bool,
) -> Vec<V> {
    let mut attrs = vec![json!({"key":"result","value":{"stringValue":result}})];
    let mut labels = format!("operation=\"{name}\"");
    let mut suffix = String::new();
    let counts = if name == "ai.chat" {
        let mut m = model(data);
        if st.models.len() >= 32 && !st.models.contains(m) {
            m = "other"
        }
        st.models.insert(m.into());
        suffix = format!(",model=\"{m}\"");
        attrs.push(json!({"key":"gen_ai.response.model","value":{"stringValue":m}}));
        let tokens = usage(data);
        if ["input", "output"]
            .iter()
            .any(|k| !tokens.iter().any(|(t, _)| t == k))
        {
            counter(
                &mut st.ai,
                format!("sidequest_ai_missing_usage_total{{model=\"{m}\"}}"),
                1.,
            )
        }
        for (kind, x) in tokens {
            counter(
                &mut st.ai,
                format!("sidequest_ai_tokens_total{{model=\"{m}\",kind=\"{kind}\"}}"),
                x,
            );
            attrs.push(json!({"key":kind,"value":{"intValue":x.to_string()}}))
        }
        if router && let Some(cost) = data["usage"]["cost"].as_f64().filter(|x| *x >= 0.) {
            counter(
                &mut st.ai,
                format!("sidequest_openrouter_cost_usd_total{{model=\"{m}\"}}"),
                cost,
            );
            attrs.push(json!({"key":"cost_usd","value":{"doubleValue":cost}}))
        }
        &mut st.ai
    } else {
        &mut st.counters
    };
    counter(
        counts,
        format!("sidequest_calls_total{{{labels},result=\"{result}\"{suffix}}}"),
        1.,
    );
    labels += &suffix;
    for b in [
        "0.01", "0.1", "0.5", "1", "2", "5", "10", "30", "60", "120", "300", "+Inf",
    ] {
        counter(
            &mut st.counters,
            format!("sidequest_duration_seconds_bucket{{{labels},le=\"{b}\"}}"),
            if elapsed <= b.parse().unwrap_or(f64::INFINITY) {
                1.
            } else {
                0.
            },
        )
    }
    counter(
        &mut st.counters,
        format!("sidequest_duration_seconds_sum{{{labels}}}"),
        elapsed,
    );
    counter(
        &mut st.counters,
        format!("sidequest_duration_seconds_count{{{labels}}}"),
        1.,
    );
    attrs
}
pub fn record(name: &str, result: &str, start: i64, data: &V, router: bool) {
    let Some(mon) = MON.get() else { return };
    let end = now();
    let mut stats = mon.stats.lock().unwrap();
    let attrs = update(
        &mut stats,
        name,
        result,
        (end - start).max(0) as f64 / 1000.,
        data,
        router,
    );
    if name == "ai.chat" && persist(&mon.file, &stats.ai).is_err() {
        stats.errors += 1
    }
    if mon.export.is_some() {
        TRACE.with_borrow_mut(|state|if let Some((trace,parent,spans))=state{
 let root=name.starts_with("api.")||matches!(name,"telegram.webhook"|"mcp.request");
 let mut span=json!({"name":name,"kind":if root{2}else if name.starts_with("missions."){1}else{3},"traceId":trace,"spanId":if root{parent.clone()}else{random()[..16].to_string()},"startTimeUnixNano":(start*1000000).to_string(),"endTimeUnixNano":(end*1000000).to_string(),"status":{"code":if result=="ok"{1}else{2}},"attributes":attrs});
 if !root{span["parentSpanId"]=json!(parent)}spans.push(span)
 })
    }
}
fn persist(file: &std::path::Path, c: &Counts) -> Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(file.parent().unwrap())?;
    serde_json::to_writer(&mut tmp, &c.iter().collect::<Vec<_>>())?;
    tmp.persist(file)?;
    Ok(())
}
pub fn observe<T>(name: &str, f: impl FnOnce() -> Result<T>) -> Result<T> {
    let start = now();
    let r = f();
    let status = match &r {
        Ok(_) => "ok".into(),
        Err(e) => e
            .downcast_ref::<Fault>()
            .map(|f| format!("http_{}", f.0))
            .unwrap_or("error".into()),
    };
    record(name, &status, start, &V::Null, false);
    r
}
pub fn http(path: &str, method: &str, f: impl FnOnce() -> Result<Response>) -> Result<Response> {
    let Some(mon) = MON.get() else { return f() };
    let name = match path {
        "/mcp" => "mcp.request",
        "/api/state" => "api.poll",
        "/api/telegram/webhook" => "telegram.webhook",
        _ if path.starts_with("/api/") => {
            if method == "GET" {
                "api.read"
            } else {
                "api.write"
            }
        }
        _ => return f(),
    };
    let trace = random()[..32].to_owned();
    if mon.export.is_some() && name != "api.poll" {
        TRACE.replace(Some((trace.clone(), random()[..16].into(), vec![])));
    }
    let at = now();
    let mut response = f();
    let code = match &response {
        Ok(r) => r.status().as_u16(),
        Err(e) => e.downcast_ref::<Fault>().map_or(500, |f| f.0),
    };
    let status = if code < 400 {
        "ok".into()
    } else {
        format!("http_{code}")
    };
    record(name, &status, at, &V::Null, false);
    if let Some((_, _, spans)) = TRACE.take()
        && let Some(out) = &mon.export
        && !matches!(code, 401 | 403 | 404)
    {
        if let Ok(r) = &mut response {
            r.headers_mut().insert("x-trace-id", trace.parse()?);
        }
        if out.try_send(json!({"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"sidequest"}}]},"scopeSpans":[{"scope":{"name":"sidequest"},"spans":spans}]}]})).is_err(){mon.stats.lock().unwrap().dropped+=1}
    }
    response
}
fn poll() -> Result<String> {
    let data: V = telegram::client(Duration::from_secs(8))?
        .get("https://openrouter.ai/api/v1/key")
        .bearer_auth(env("AI_API_KEY"))
        .send()?
        .error_for_status()?
        .json()?;
    let d = &data["data"];
    ensure!(d["usage"].as_f64().is_some_and(|x| x >= 0.));
    let mut result = "sidequest_openrouter_key_up 1\n".to_string();
    for (k, period) in [
        ("usage", "all"),
        ("usage_daily", "day"),
        ("usage_weekly", "week"),
        ("usage_monthly", "month"),
    ] {
        if let Some(x) = d[k].as_f64() {
            result += &format!("sidequest_openrouter_key_usage_usd{{period=\"{period}\"}} {x}\n")
        }
    }
    if let Some(limit) = d["limit"].as_f64() {
        result += &format!("sidequest_openrouter_key_limit_usd {limit}\n");
        if let Some(x) = d["limit_remaining"].as_f64() {
            result += &format!("sidequest_openrouter_key_remaining_usd {x}\n")
        }
    }
    Ok(result)
}
fn scrape() -> String {
    let mon = MON.get().unwrap();
    let mut out = String::from("# TYPE sidequest_duration_seconds histogram\n");
    if let Ok(res) = std::process::Command::new("df")
        .arg("-Pk")
        .arg(mon.file.parent().unwrap())
        .output()
        && let Some(n) = String::from_utf8_lossy(&res.stdout)
            .lines()
            .last()
            .and_then(|l| l.split_whitespace().nth(3))
            .and_then(|x| x.parse::<u64>().ok())
    {
        out += &format!("sidequest_data_available_bytes {}\n", n * 1024)
    }
    if let Ok(t) = fs::read_to_string("/proc/self/status")
        && let Some(n) = t
            .lines()
            .find(|l| l.starts_with("VmRSS:"))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|x| x.parse::<u64>().ok())
    {
        out += &format!("sidequest_process_resident_bytes {}\n", n * 1024)
    }
    let st = mon.stats.lock().unwrap();
    for (k, v) in st.counters.iter().chain(st.ai.iter()) {
        out += &format!("{k} {v}\n")
    }
    out += &st.key;
    out += &format!(
        "sidequest_trace_dropped_total {}\nsidequest_monitor_errors_total {}\nsidequest_process_start_time_seconds {}\n",
        st.dropped, st.errors, mon.started
    );
    out
}
pub fn start(app: &App, host: &str) -> Result<()> {
    let port = env("METRICS_PORT");
    if port.is_empty() {
        return Ok(());
    }
    let listener = std::net::TcpListener::bind((host, port.parse::<u16>()?))?;
    listener.set_nonblocking(true)?;
    let file = app.file.with_file_name("ai-counters.json");
    let mut st = Stats::default();
    if file.exists() {
        let pairs: Vec<(String, f64)> = serde_json::from_slice(&fs::read(&file)?)?;
        st.ai.extend(pairs)
    }
    let endpoint = env("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT");
    let (sender, rx) = mpsc::sync_channel::<V>(8);
    let enabled = !endpoint.is_empty();
    MON.set(Monitor {
        stats: Mutex::new(st),
        file,
        export: enabled.then_some(sender),
        started: now() / 1000,
    })
    .ok();
    if enabled {
        std::thread::spawn(move || {
            for trace in rx {
                if !telegram::client(Duration::from_secs(2))
                    .ok()
                    .and_then(|c| c.post(&endpoint).json(&trace).send().ok())
                    .is_some_and(|r| r.status().is_success())
                {
                    MON.get().unwrap().stats.lock().unwrap().dropped += 1
                }
            }
        });
    }
    if env("AI_BASE_URL").trim_end_matches('/') == "https://openrouter.ai/api/v1"
        && !env("AI_API_KEY").is_empty()
    {
        std::thread::spawn(|| {
            loop {
                let v = poll().unwrap_or_else(|_| "sidequest_openrouter_key_up 0\n".into());
                MON.get().unwrap().stats.lock().unwrap().key = v;
                std::thread::sleep(Duration::from_secs(300))
            }
        });
    }
    std::thread::spawn(move || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let server = Router::new().route(
                    "/metrics",
                    axum::routing::get(|| async {
                        tokio::task::spawn_blocking(scrape)
                            .await
                            .unwrap_or_default()
                    }),
                );
                let _ =
                    axum::serve(tokio::net::TcpListener::from_std(listener).unwrap(), server).await;
            })
    });
    Ok(())
}
#[test]
fn private_counters() -> Result<()> {
    let mut st = Stats::default();
    let v = json!({"model":"example/free","text":"secret prompt","usage":{"prompt_tokens":77,"completion_tokens":8,"cost":0.012,"prompt_tokens_details":{"cached_tokens":23},"completion_tokens_details":{"reasoning_tokens":5}}});
    let attrs = update(&mut st, "ai.chat", "ok", 1., &v, true);
    assert_eq!(
        st.ai["sidequest_ai_tokens_total{model=\"example/free\",kind=\"input\"}"],
        77.
    );
    assert_eq!(
        st.ai["sidequest_ai_tokens_total{model=\"example/free\",kind=\"cache_read\"}"],
        23.
    );
    assert_eq!(
        st.ai["sidequest_ai_tokens_total{model=\"example/free\",kind=\"reasoning\"}"],
        5.
    );
    assert_eq!(
        st.ai["sidequest_openrouter_cost_usd_total{model=\"example/free\"}"],
        0.012
    );
    let tmp = tempfile::tempdir()?;
    let file = tmp.path().join("test.json");
    persist(&file, &st.ai)?;
    let data = fs::read_to_string(file)?;
    assert!(!data.contains("secret prompt"));
    assert!(!json!(attrs).to_string().contains("secret prompt"));
    let pairs: Vec<(String, f64)> = serde_json::from_str(&data)?;
    assert_eq!(pairs.into_iter().collect::<Counts>(), st.ai);
    Ok(())
}

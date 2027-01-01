use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use encoding_rs::{Encoding, GB18030, UTF_8};
use reqwest::header::{
    HeaderMap, HeaderName, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, CONTENT_TYPE, REFERER, USER_AGENT,
};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const MAX_HTML_BYTES: usize = 12 * 1024 * 1024;
const MAX_BINARY_BYTES: usize = 15 * 1024 * 1024;
const MAX_WEBDAV_BYTES: usize = 64 * 1024 * 1024;

fn validate_http_url(raw: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(raw.trim()).map_err(|_| format!("无效网址: {raw}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!("不支持的协议: {}", parsed.scheme()));
    }
    Ok(parsed)
}

async fn read_body_limited(
    mut resp: reqwest::Response,
    max_bytes: usize,
    err_prefix: &str,
) -> Result<Vec<u8>, String> {
    if let Some(cl) = resp.content_length() {
        if cl as usize > max_bytes {
            return Err(format!("资源体积超过 {}MB 限制", max_bytes / (1024 * 1024)));
        }
    }
    let cap = resp
        .content_length()
        .map(|n| (n as usize).min(max_bytes).min(2 * 1024 * 1024))
        .unwrap_or(0);
    let mut buf = Vec::with_capacity(cap);
    while let Some(chunk) = resp.chunk().await.map_err(|e| format!("{err_prefix}: {e}"))? {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(format!("资源体积超过 {}MB 限制", max_bytes / (1024 * 1024)));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}
const MAX_HTML_BYTES: usize = 12 * 1024 * 1024;
const MAX_BINARY_BYTES: usize = 15 * 1024 * 1024;
const MAX_WEBDAV_BYTES: usize = 64 * 1024 * 1024;

fn validate_http_url(raw: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(raw.trim()).map_err(|_| format!("无效网址: {raw}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!("不支持的协议: {}", parsed.scheme()));
    }
    Ok(parsed)
}

async fn read_body_limited(
    mut resp: reqwest::Response,
    max_bytes: usize,
    err_prefix: &str,
) -> Result<Vec<u8>, String> {
    if let Some(cl) = resp.content_length() {
        if cl as usize > max_bytes {
            return Err(format!("资源体积超过 {}MB 限制", max_bytes / (1024 * 1024)));
        }
    }
    let cap = resp
        .content_length()
        .map(|n| (n as usize).min(max_bytes).min(2 * 1024 * 1024))
        .unwrap_or(0);
    let mut buf = Vec::with_capacity(cap);
    while let Some(chunk) = resp.chunk().await.map_err(|e| format!("{err_prefix}: {e}"))? {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(format!("资源体积超过 {}MB 限制", max_bytes / (1024 * 1024)));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

static POOLED_COOKIE_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static POOLED_PLAIN_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchHtmlResult {
    status: u16,
    final_url: String,
    content_type: String,
    detected_encoding: String,
    html: String,
    error_hint: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchBinaryResult {
    status: u16,
    final_url: String,
    content_type: String,
    data_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveFileResult {
    saved_path: String,
    bytes_written: usize,
    mode: String,
    cancelled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavResult {
    status: u16,
    ok: bool,
    content_type: String,
    body_text: String,
    body_base64: Option<String>,
}

fn build_pooled_client(enable_cookies: bool) -> Result<reqwest::Client, String> {
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static(DEFAULT_UA));
    headers.insert(
        ACCEPT,
        HeaderValue::from_static(
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        ),
    );
    headers.insert(
        ACCEPT_LANGUAGE,
        HeaderValue::from_static("zh-CN,zh;q=0.9,en;q=0.8"),
    );

    reqwest::Client::builder()
        .default_headers(headers)
        .cookie_store(enable_cookies)
        .pool_max_idle_per_host(16)
        .pool_idle_timeout(Duration::from_secs(60))
        .tcp_keepalive(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::limited(10))
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("初始化网络客户端失败: {e}"))
}

fn get_shared_client(use_cookies: bool) -> Result<&'static reqwest::Client, String> {
    let slot = if use_cookies {
        &POOLED_COOKIE_CLIENT
    } else {
        &POOLED_PLAIN_CLIENT
    };
    if let Some(client) = slot.get() {
        return Ok(client);
    }
    let created = build_pooled_client(use_cookies)?;
    let _ = slot.set(created);
    slot.get()
        .ok_or_else(|| "获取共享网络客户端失败".to_string())
}

fn detect_client_redirect_url(html: &str, base_url: &str) -> Option<String> {
    // 仅对短跳转页检测 <meta http-equiv="refresh"> 或简单 JS location 跳转，避免误伤正文
    if html.len() > 24_576 {
        return None;
    }
    let lower = html.to_ascii_lowercase();
    if let Some(pos) = lower.find("http-equiv") {
        let mut end = html.len().min(pos + 512);
        while end > pos && !html.is_char_boundary(end) {
            end -= 1;
        }
        let slice = &html[pos..end];
        let slice_lower = slice.to_ascii_lowercase();
        if slice_lower.contains("refresh") {
            if let Some(u_pos) = slice_lower.find("url=") {
                let raw = slice[u_pos + 4..].trim_start();
                let candidate: String = raw
                    .trim_start_matches(|c| c == '"' || c == '\'')
                    .chars()
                    .take_while(|c| !matches!(c, '"' | '\'' | '>' | ' ' | '\r' | '\n'))
                    .collect();
                if !candidate.is_empty() {
                    if let Ok(base) = reqwest::Url::parse(base_url) {
                        if let Ok(resolved) = base.join(&candidate) {
                            if matches!(resolved.scheme(), "http" | "https") && resolved.as_str() != base_url {
                                return Some(resolved.to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    if html.len() < 4096 {
        for marker in [
            "window.location.href=",
            "window.location.href =",
            "location.href=",
            "location.href =",
            "location.replace(",
            "window.location.replace(",
        ] {
            if let Some(pos) = lower.find(marker) {
                let after = html[pos + marker.len()..].trim_start();
                let quote = after.chars().next()?;
                if quote == '"' || quote == '\'' {
                    let rest = &after[quote.len_utf8()..];
                    if let Some(end) = rest.find(quote) {
                        let candidate = rest[..end].trim();
                        if !candidate.is_empty() {
                            if let Ok(base) = reqwest::Url::parse(base_url) {
                                if let Ok(resolved) = base.join(candidate) {
                                    if matches!(resolved.scheme(), "http" | "https") && resolved.as_str() != base_url {
                                        return Some(resolved.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

fn normalize_encoding_label(raw: &str) -> &'static Encoding {
    let lower = raw.trim().to_ascii_lowercase();
    if lower == "gbk" || lower == "gb2312" || lower == "gb18030" || lower == "cp936" || lower == "x-gbk" || lower == "gb_2312" {
        return GB18030;
    }
    if lower == "utf-8" || lower == "utf8" {
        return UTF_8;
    }
    Encoding::for_label(lower.as_bytes()).unwrap_or(UTF_8)
}

fn extract_charset_from_header(content_type: &str) -> Option<String> {
    for part in content_type.split(';') {
        let trimmed = part.trim();
        if let Some(rest) = trimmed.strip_prefix("charset=").or_else(|| trimmed.strip_prefix("CHARSET=")) {
            let clean = rest.trim_matches(|c| c == '"' || c == '\'' || c == ' ');
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        } else if trimmed.len() > 8 && trimmed.as_bytes()[..8].eq_ignore_ascii_case(b"charset=") {
            let clean = trimmed[8..].trim_matches(|c| c == '"' || c == '\'' || c == ' ');
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

fn extract_charset_from_html_head(bytes: &[u8]) -> Option<String> {
    let sample_len = bytes.len().min(4096);
    let head = String::from_utf8_lossy(&bytes[..sample_len]).to_ascii_lowercase();
    // 扫描 charset=
    let mut search_from = 0;
    while let Some(pos) = head[search_from..].find("charset") {
        let abs = search_from + pos;
        let after = head[abs + 7..].trim_start();
        if let Some(eq_rest) = after.strip_prefix('=') {
            let val_start = eq_rest.trim_start().trim_start_matches(|c| c == '"' || c == '\'');
            let val: String = val_start
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .collect();
            if !val.is_empty() {
                return Some(val);
            }
        }
        search_from = abs + 7;
    }
    None
}

fn decode_html_bytes(bytes: &[u8], content_type: &str, hint: Option<&str>) -> (String, String) {
    // 1. 用户/规则强制指定编码
    if let Some(h) = hint {
        let trimmed = h.trim();
        if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("auto") {
            let enc = normalize_encoding_label(trimmed);
            let (cow, _, _) = enc.decode(bytes);
            return (cow.into_owned(), enc.name().to_string());
        }
    }

    // 2. HTML <meta charset> 往往比 CDN header 更准确
    if let Some(meta_cs) = extract_charset_from_html_head(bytes) {
        let enc = normalize_encoding_label(&meta_cs);
        let (cow, _, had_errors) = enc.decode(bytes);
        if !had_errors || enc == GB18030 {
            return (cow.into_owned(), enc.name().to_string());
        }
        // 若声称 UTF-8 但有明显解码错误，回退探测 GB18030
        if enc == UTF_8 {
            let (gb_cow, _, gb_errors) = GB18030.decode(bytes);
            if !gb_errors {
                return (gb_cow.into_owned(), GB18030.name().to_string());
            }
        }
        return (cow.into_owned(), enc.name().to_string());
    }

    // 3. HTTP Content-Type 头部 charset
    if let Some(hdr_cs) = extract_charset_from_header(content_type) {
        let enc = normalize_encoding_label(&hdr_cs);
        let (cow, _, had_errors) = enc.decode(bytes);
        if !had_errors || enc == GB18030 {
            return (cow.into_owned(), enc.name().to_string());
        }
    }

    // 4. 字节级 UTF-8 有效性探测，失败则按 GB18030 解码
    if let Ok(s) = std::str::from_utf8(bytes) {
        return (s.to_string(), UTF_8.name().to_string());
    }
    let (gb_cow, _, _) = GB18030.decode(bytes);
    (gb_cow.into_owned(), GB18030.name().to_string())
}

fn diagnose_error(status: u16, html: &str) -> Option<String> {
    if status == 403 && (html.contains("当前区域禁止访问") || html.contains("Forbidden") || html.contains("ceracdn")) {
        return Some("目标站点拒绝当前出口 IP 访问（HTTP 403 / 区域限制）。若开启了海外代理或 VPN，请切换直连或关闭代理后重试。".to_string());
    }
    if status == 403 {
        return Some("目标站点返回 HTTP 403，可能触发了反爬校验、地区封锁或缺少 Referer。".to_string());
    }
    if status == 404 {
        return Some("目标页面不存在（HTTP 404），请检查网址是否正确。".to_string());
    }
    if status == 429 {
        return Some("请求过于频繁（HTTP 429），请调低并发数或增大抓取间隔后重试。".to_string());
    }
    if status >= 500 {
        return Some(format!("目标服务器异常（HTTP {status}），请稍后重试。"));
    }
    None
}

fn diagnose_network_error(err: &reqwest::Error) -> String {
    let msg = err.to_string();
    let lower = msg.to_ascii_lowercase();
    if err.is_timeout() {
        return "请求超时，目标站点响应过慢或网络不可达。".to_string();
    }
    if lower.contains("tls") || lower.contains("ssl") || lower.contains("handshake") || lower.contains("eof") || lower.contains("connection reset") {
        return format!("TLS/连接被目标站点中途断开（若开启了代理/VPN，部分国内小说站会拦截海外代理，请尝试直连或切换 HTTP）。原始信息: {msg}");
    }
    if lower.contains("dns") || lower.contains("resolve") {
        return format!("域名解析失败，请检查网络连接或网址拼写。原始信息: {msg}");
    }
    format!("网络请求失败: {msg}")
}

fn encode_gbk_percent(input: &str) -> String {
    let (bytes, _, _) = GB18030.encode(input);
    let mut out = String::with_capacity(bytes.len() * 3);
    for &b in bytes.as_ref() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn expand_gbk_placeholders(text: &str) -> String {
    let marker = "{{gbk:";
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(marker) {
        out.push_str(&rest[..start]);
        let after_start = &rest[start + marker.len()..];
        if let Some(end) = after_start.find("}}") {
            let keyword = &after_start[..end];
            out.push_str(&encode_gbk_percent(keyword));
            rest = &after_start[end + 2..];
        } else {
            out.push_str(marker);
            rest = after_start;
        }
    }
    out.push_str(rest);
    out
}

#[tauri::command]
async fn native_fetch_html(
    url: String,
    encoding_hint: Option<String>,
    referer: Option<String>,
    method: Option<String>,
    body: Option<String>,
    content_type: Option<String>,
    timeout_secs: Option<u64>,
    headers: Option<HashMap<String, String>>,
    skip_cookies: Option<bool>,
) -> Result<FetchHtmlResult, String> {
    let effective_timeout = timeout_secs.unwrap_or(25).clamp(3, 60);
    let client = get_shared_client(!skip_cookies.unwrap_or(false))?;
    let mut current_url = expand_gbk_placeholders(&url);
    let mut current_referer = referer;
    let is_post = method
        .as_deref()
        .map(|m| m.eq_ignore_ascii_case("POST"))
        .unwrap_or(false);

    for hop in 0..=2u8 {
        validate_http_url(&current_url)?;
        let mut req = if is_post && hop == 0 {
            let expanded_body = body.as_deref().map(expand_gbk_placeholders).unwrap_or_default();
            let ct = content_type
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("application/x-www-form-urlencoded");
            client
                .post(&current_url)
                .header(CONTENT_TYPE, ct)
                .body(expanded_body)
        } else {
            client.get(&current_url)
        };
        req = req.timeout(Duration::from_secs(effective_timeout));
        if let Some(ref_val) = current_referer.as_deref().filter(|s| !s.trim().is_empty()) {
            req = req.header(REFERER, ref_val);
        }
        if let Some(ref extra_headers) = headers {
            for (k, v) in extra_headers {
                if let (Ok(name), Ok(val)) = (
                    HeaderName::from_bytes(k.trim().as_bytes()),
                    HeaderValue::from_str(v.trim()),
                ) {
                    req = req.header(name, val);
                }
            }
        }

        let resp = req.send().await.map_err(|e| diagnose_network_error(&e))?;
        let status = resp.status().as_u16();
        let final_url = resp.url().to_string();
        let resp_ct = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();

        let bytes = read_body_limited(resp, MAX_HTML_BYTES, "读取响应内容失败").await?;
        let (html, detected_encoding) = decode_html_bytes(&bytes, &resp_ct, encoding_hint.as_deref());

        if status < 400 && hop < 2 {
            if let Some(next_url) = detect_client_redirect_url(&html, &final_url) {
                current_referer = Some(final_url);
                current_url = next_url;
                continue;
            }
        }

        let error_hint = diagnose_error(status, &html);
        return Ok(FetchHtmlResult {
            status,
            final_url,
            content_type: resp_ct,
            detected_encoding,
            html,
            error_hint,
        });
    }

    Err("客户端跳转次数过多".to_string())
}

fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

#[tauri::command]
async fn native_fetch_binary(
    url: String,
    referer: Option<String>,
) -> Result<FetchBinaryResult, String> {
    validate_http_url(&url)?;
    let client = get_shared_client(true)?;
    let mut req = client.get(&url).timeout(Duration::from_secs(25));
    if let Some(ref_val) = referer.as_deref().filter(|s| !s.trim().is_empty()) {
        req = req.header(REFERER, ref_val);
    }

    let resp = req.send().await.map_err(|e| diagnose_network_error(&e))?;
    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
    let mut content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .split(';')
        .next()
        .unwrap_or("application/octet-stream")
        .trim()
        .to_ascii_lowercase();

    let bytes = read_body_limited(resp, MAX_BINARY_BYTES, "读取二进制数据失败").await?;
    if !content_type.starts_with("image/") {
        if let Some(sniffed) = sniff_image_mime(&bytes) {
            content_type = sniffed.to_string();
        }
    }
    let encoded = BASE64_STANDARD.encode(&bytes);
    let data_url = format!("data:{content_type};base64,{encoded}");

    Ok(FetchBinaryResult {
        status,
        final_url,
        content_type,
        data_url,
    })
}

fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' => '_',
            _ if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "inkforge-export.epub".to_string()
    } else {
        trimmed.to_string()
    }
}

fn unique_target_path(dir: &Path, filename: &str) -> PathBuf {
    let base_path = dir.join(filename);
    if !base_path.exists() {
        return base_path;
    }
    let path = Path::new(filename);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("export");
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
    for idx in 1..=999 {
        let candidate_name = if ext.is_empty() {
            format!("{stem} ({idx})")
        } else {
            format!("{stem} ({idx}).{ext}")
        };
        let candidate = dir.join(candidate_name);
        if !candidate.exists() {
            return candidate;
        }
    }
    base_path
}

fn resolve_save_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let candidates: Vec<Option<PathBuf>> = vec![
        app.path().download_dir().ok(),
        app.path().document_dir().ok(),
        app.path().app_data_dir().ok(),
    ];

    for base in candidates.into_iter().flatten() {
        let sub = base.join("InkForgeReader");
        if fs::create_dir_all(&sub).is_ok() {
            return Ok(sub);
        }
    }
    Err("无法找到可写的文件导出目录".to_string())
}

#[tauri::command]
async fn native_save_file(
    app: AppHandle,
    filename: String,
    base64_data: String,
    mode: Option<String>,
) -> Result<SaveFileResult, String> {
    let safe_name = sanitize_filename(&filename);
    let bytes = BASE64_STANDARD
        .decode(base64_data.trim())
        .map_err(|e| format!("解析导出数据失败: {e}"))?;
    let bytes_len = bytes.len();
    let requested_mode = mode.unwrap_or_else(|| "auto".to_string());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if requested_mode == "dialog" {
            use tauri_plugin_dialog::DialogExt;
            let (tx, rx) = std::sync::mpsc::channel();
            let dialog = app.dialog().file().set_file_name(&safe_name);
            dialog.save_file(move |picked| {
                let _ = tx.send(picked);
            });
            let picked_res = tauri::async_runtime::spawn_blocking(move || rx.recv()).await;
            match picked_res {
                Ok(Ok(Some(file_path))) => {
                    if let Ok(path) = file_path.into_path() {
                        if let Some(parent) = path.parent() {
                            let _ = fs::create_dir_all(parent);
                        }
                        if fs::write(&path, &bytes).is_ok() {
                            return Ok(SaveFileResult {
                                saved_path: path.to_string_lossy().to_string(),
                                bytes_written: bytes_len,
                                mode: "dialog".to_string(),
                                cancelled: false,
                            });
                        }
                    }
                    // 路径不可写或权限受限时自动回退到下载目录
                }
                Ok(Ok(None)) => {
                    return Ok(SaveFileResult {
                        saved_path: String::new(),
                        bytes_written: 0,
                        mode: "dialog".to_string(),
                        cancelled: true,
                    });
                }
                _ => {
                    // 对话框线程/权限异常时自动降级直存下载目录
                }
            }
            let dir = resolve_save_dir(&app)?;
            let target = unique_target_path(&dir, &safe_name);
            fs::write(&target, &bytes).map_err(|e| format!("写入文件失败: {e}"))?;
            return Ok(SaveFileResult {
                saved_path: target.to_string_lossy().to_string(),
                bytes_written: bytes_len,
                mode: "direct-fallback".to_string(),
                cancelled: false,
            });
        }
    }

    let _ = requested_mode;
    let dir = resolve_save_dir(&app)?;
    let target = unique_target_path(&dir, &safe_name);
    fs::write(&target, &bytes).map_err(|e| format!("写入文件失败: {e}"))?;
    Ok(SaveFileResult {
        saved_path: target.to_string_lossy().to_string(),
        bytes_written: bytes_len,
        mode: "direct".to_string(),
        cancelled: false,
    })
}

#[tauri::command]
async fn native_webdav_request(
    url: String,
    method: String,
    username: Option<String>,
    password: Option<String>,
    body_base64: Option<String>,
    body_text: Option<String>,
    content_type: Option<String>,
    depth: Option<String>,
    response_as_base64: Option<bool>,
    timeout_secs: Option<u64>,
) -> Result<WebDavResult, String> {
    validate_http_url(&url)?;
    validate_http_url(&url)?;
    let effective_timeout = timeout_secs.unwrap_or(60).clamp(5, 180);
    let client = get_shared_client(false)?;
    let http_method = reqwest::Method::from_bytes(method.trim().to_ascii_uppercase().as_bytes())
        .map_err(|_| format!("不支持的 WebDAV 方法: {method}"))?;

    let mut req = client
        .request(http_method, &url)
        .timeout(Duration::from_secs(effective_timeout));

    if let Some(user) = username.as_deref().filter(|s| !s.is_empty()) {
        req = req.basic_auth(user, password.as_deref());
    }
    if let Some(d) = depth.as_deref().filter(|s| !s.trim().is_empty()) {
        req = req.header("Depth", d.trim());
    }
    if let Some(ct) = content_type.as_deref().filter(|s| !s.trim().is_empty()) {
        req = req.header(CONTENT_TYPE, ct.trim());
    }
    if let Some(b64) = body_base64.as_deref() {
        let raw = BASE64_STANDARD
            .decode(b64.trim())
            .map_err(|e| format!("编码 WebDAV 上传数据失败: {e}"))?;
        req = req.body(raw);
    } else if let Some(txt) = body_text {
        req = req.body(txt);
    }

    let resp = req.send().await.map_err(|e| diagnose_network_error(&e))?;
    let status = resp.status().as_u16();
    let ok = resp.status().is_success();
    let resp_ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    let bytes = read_body_limited(resp, MAX_WEBDAV_BYTES, "读取 WebDAV 响应失败").await?;
    if response_as_base64.unwrap_or(false) {
        let b64 = BASE64_STANDARD.encode(&bytes);
        return Ok(WebDavResult {
            status,
            ok,
            content_type: resp_ct,
            body_text: String::new(),
            body_base64: Some(b64),
        });
    }

    let text = String::from_utf8_lossy(&bytes).into_owned();
    Ok(WebDavResult {
        status,
        ok,
        content_type: resp_ct,
        body_text: text,
        body_base64: None,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_dialog::init());

    builder
        .invoke_handler(tauri::generate_handler![
            native_fetch_html,
            native_fetch_binary,
            native_save_file,
            native_webdav_request
        ])
        .run(tauri::generate_context!())
        .expect("启动墨铸阅读 Tauri 应用失败");
}

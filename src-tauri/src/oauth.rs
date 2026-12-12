//! One-shot loopback server for the OAuth redirect. `oauth_prepare` binds a free port on
//! 127.0.0.1 (the UI needs the port for the redirect URI before opening the browser),
//! `oauth_wait` waits for Lichess to redirect the browser back, answers with a friendly page and
//! returns the query parameters. Validating `state` and exchanging the code is done by the UI.

use serde::Serialize;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const CALLBACK_PATH: &str = "/callback";

#[derive(Default)]
pub struct OAuthState {
    listener: Mutex<Option<TcpListener>>,
    cancel: Mutex<Arc<AtomicBool>>,
}

#[derive(Serialize, Debug, PartialEq, Default)]
pub struct Callback {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

#[tauri::command]
pub fn oauth_prepare(state: tauri::State<OAuthState>) -> Result<u16, String> {
    // A previous attempt that is still waiting is abandoned.
    state.cancel.lock().unwrap().store(true, Ordering::SeqCst);
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    *state.cancel.lock().unwrap() = Arc::new(AtomicBool::new(false));
    *state.listener.lock().unwrap() = Some(listener);
    Ok(port)
}

#[tauri::command]
pub fn oauth_cancel(state: tauri::State<OAuthState>) {
    state.cancel.lock().unwrap().store(true, Ordering::SeqCst);
    *state.listener.lock().unwrap() = None;
}

#[tauri::command]
pub async fn oauth_wait(state: tauri::State<'_, OAuthState>, timeout_secs: u64, lang: String) -> Result<Callback, String> {
    let listener = state.listener.lock().unwrap().take().ok_or("no sign-in in progress")?;
    let cancel = state.cancel.lock().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || serve(listener, &cancel, Duration::from_secs(timeout_secs), &lang))
        .await
        .map_err(|e| e.to_string())?
}

/// Accept connections until the real callback arrives, the deadline passes or it is cancelled.
pub fn serve(listener: TcpListener, cancel: &AtomicBool, timeout: Duration, lang: &str) -> Result<Callback, String> {
    let deadline = Instant::now() + timeout;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        if Instant::now() >= deadline {
            return Err("timeout".into());
        }
        match listener.accept() {
            Ok((stream, _)) => {
                if let Some(cb) = handle(stream, lang) {
                    return Ok(cb);
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(40)),
            Err(e) => return Err(e.to_string()),
        }
    }
}

fn handle(mut stream: TcpStream, lang: &str) -> Option<Callback> {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    while buf.len() < 8192 && !buf.windows(4).any(|w| w == b"\r\n\r\n") {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    }
    let text = String::from_utf8_lossy(&buf);
    let target = text.lines().next().and_then(parse_request_line);
    let (path, query) = match target {
        Some(t) => t,
        None => {
            respond(&mut stream, "400 Bad Request", "text/plain; charset=utf-8", "Bad request");
            return None;
        }
    };
    if path != CALLBACK_PATH {
        respond(&mut stream, "404 Not Found", "text/plain; charset=utf-8", "Not found");
        return None;
    }
    let cb = parse_query(&query);
    if cb.code.is_none() && cb.error.is_none() {
        respond(&mut stream, "400 Bad Request", "text/plain; charset=utf-8", "Missing parameters");
        return None;
    }
    respond(&mut stream, "200 OK", "text/html; charset=utf-8", &page(cb.error.is_none(), lang));
    Some(cb)
}

fn respond(stream: &mut TcpStream, status: &str, content_type: &str, body: &str) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
}

/// `GET /callback?code=x HTTP/1.1` -> ("/callback", "code=x")
pub fn parse_request_line(line: &str) -> Option<(String, String)> {
    let mut parts = line.split_whitespace();
    if parts.next()? != "GET" {
        return None;
    }
    let target = parts.next()?;
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    Some((path.to_string(), query.to_string()))
}

pub fn parse_query(query: &str) -> Callback {
    let mut cb = Callback::default();
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        match k {
            "code" => cb.code = Some(percent_decode(v)),
            "state" => cb.state = Some(percent_decode(v)),
            "error" => cb.error = Some(percent_decode(v)),
            _ => {}
        }
    }
    cb
}

pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() && hex(b[i + 1]).is_some() && hex(b[i + 2]).is_some() => {
                out.push(hex(b[i + 1]).unwrap() * 16 + hex(b[i + 2]).unwrap());
                i += 2;
            }
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn page(ok: bool, lang: &str) -> String {
    let da = lang == "da";
    let (title, text) = match (ok, da) {
        (true, true) => ("Du er logget ind", "Du kan lukke denne fane og vende tilbage til ChessBloom."),
        (true, false) => ("You are signed in", "You can close this tab and go back to ChessBloom."),
        (false, true) => ("Login blev ikke gennemført", "Du kan lukke denne fane og prøve igen i ChessBloom."),
        (false, false) => ("Sign-in was not completed", "You can close this tab and try again in ChessBloom."),
    };
    let mark = if ok { "✓" } else { "!" };
    let color = if ok { "#3b7d3b" } else { "#a05a00" };
    format!(
        "<!doctype html><html lang=\"{lang}\"><head><meta charset=\"utf-8\"><title>ChessBloom</title>\
<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
<style>body{{font-family:system-ui,sans-serif;background:#f4f1ea;color:#262421;display:grid;place-items:center;min-height:100vh;margin:0}}\
main{{background:#fff;border-radius:16px;padding:2.5rem 3rem;text-align:center;box-shadow:0 4px 24px #0002;max-width:28rem}}\
.m{{font-size:3rem;color:{color};line-height:1}}h1{{margin:.6rem 0}}p{{color:#555;margin:0}}</style></head>\
<body><main><div class=\"m\">{mark}</div><h1>{title}</h1><p>{text}</p></main></body></html>",
        lang = if da { "da" } else { "en" }
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_request_line_and_query() {
        let (p, q) = parse_request_line("GET /callback?code=abc%20d&state=x+y HTTP/1.1").unwrap();
        assert_eq!(p, "/callback");
        let cb = parse_query(&q);
        assert_eq!(cb.code.as_deref(), Some("abc d"));
        assert_eq!(cb.state.as_deref(), Some("x y"));
        assert!(parse_request_line("POST /callback HTTP/1.1").is_none());
    }

    #[test]
    fn percent_decode_edge_cases() {
        assert_eq!(percent_decode("a%2Fb"), "a/b");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%zz"), "%zz");
        assert_eq!(percent_decode("%e2%9c%93"), "✓");
    }

    fn roundtrip(request: &str, timeout_ms: u64) -> (Result<Callback, String>, String) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let cancel = Arc::new(AtomicBool::new(false));
        let c2 = cancel.clone();
        let h = std::thread::spawn(move || serve(listener, &c2, Duration::from_millis(timeout_ms), "da"));
        let mut reply = String::new();
        if !request.is_empty() {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            s.write_all(request.as_bytes()).unwrap();
            let _ = s.read_to_string(&mut reply);
        }
        (h.join().unwrap(), reply)
    }

    #[test]
    fn serves_callback_and_ignores_stray_requests() {
        // a favicon request first must not end the wait
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let cancel = AtomicBool::new(false);
        let h = std::thread::spawn(move || serve(listener, &cancel, Duration::from_secs(5), "en"));
        let mut a = TcpStream::connect(("127.0.0.1", port)).unwrap();
        a.write_all(b"GET /favicon.ico HTTP/1.1\r\n\r\n").unwrap();
        let mut r = String::new();
        let _ = a.read_to_string(&mut r);
        assert!(r.starts_with("HTTP/1.1 404"));
        let mut b = TcpStream::connect(("127.0.0.1", port)).unwrap();
        b.write_all(b"GET /callback?code=C1&state=S1 HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
        let mut r2 = String::new();
        let _ = b.read_to_string(&mut r2);
        assert!(r2.starts_with("HTTP/1.1 200") && r2.contains("signed in"));
        let cb = h.join().unwrap().unwrap();
        assert_eq!(cb, Callback { code: Some("C1".into()), state: Some("S1".into()), error: None });
    }

    #[test]
    fn denied_authorization_returns_error_and_danish_page() {
        let (res, reply) = roundtrip("GET /callback?error=access_denied&state=S HTTP/1.1\r\n\r\n", 5000);
        let cb = res.unwrap();
        assert_eq!(cb.error.as_deref(), Some("access_denied"));
        assert!(reply.contains("ikke gennemført"));
    }

    #[test]
    fn times_out_and_cancels() {
        assert_eq!(roundtrip("", 150).0, Err("timeout".to_string()));
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let cancel = AtomicBool::new(true);
        assert_eq!(serve(listener, &cancel, Duration::from_secs(5), "en"), Err("cancelled".to_string()));
    }
}

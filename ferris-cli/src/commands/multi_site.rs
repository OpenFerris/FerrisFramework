//! `ferris serve --all-sites`: one public port, one `Host` → site dispatcher.
//!
//! # Why a dispatcher and not a second request pipeline
//!
//! A site is isolated by construction: its own database pool, files root, Redis
//! and [`ferris_core::site::SiteManager`] instances. The schema registry is
//! process-global, so serving two sites from one server instance would let one
//! site's app `DocType`s (and their versions) shadow another's. The supported
//! model is therefore still **one site per server process**; this module adds
//! the missing piece — a single address and `Host` routing — by supervising one
//! child process per site and splicing the TCP connection to the right one.
//!
//! The splice is deliberate: it forwards the first request *and* everything
//! after it unchanged, so keep-alive and WebSocket upgrades work without
//! parsing HTTP/2 frames or re-implementing the proxy. The trade-off is that a
//! connection stays bound to the site named in its first `Host` header (what
//! browsers do anyway) and that TLS must terminate in front of this process,
//! where the `Host` is visible.
//!
//! A request may name its site with `X-Frappe-Site-Name`; otherwise the
//! `Host` decides. The header is honoured only for an enabled site (the route
//! table is built from enabled sites), so an unknown name is a clear
//! `421 Misdirected Request`, never a fall-through to another site.
//!
//! Unknown hosts get `421 Misdirected Request`, the same answer a single-site
//! process gives, so the failure mode does not change with the flag.
//!
//! TLS must terminate before this process: the header and `Host` are only
//! visible in cleartext. A proxy that accepts `X-Frappe-Site-Name` from the
//! public internet should strip it from untrusted clients, because the header
//! selects among the sites this deployment already serves.

use std::collections::HashMap;
use std::net::TcpListener as StdTcpListener;
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::ServeArgs;
use crate::config::CliConfig;

/// Largest request head buffered before the proxy gives up. A normal head is a
/// few hundred bytes; the cap keeps a hostile client from making the dispatcher
/// allocate without bound before it has chosen a site.
const MAX_HEAD: usize = 16 * 1024;

/// How long a child has to start accepting connections.
const START_TIMEOUT: Duration = Duration::from_secs(60);

/// How long the proxy waits for the request head of one connection.
const HEAD_TIMEOUT: Duration = Duration::from_secs(15);

/// Run the dispatcher until `Ctrl+C` or `SIGTERM`.
///
/// # Errors
///
/// No enabled site, a site that does not start, a duplicate `Host`, or an
/// error binding the public address.
pub fn run(args: ServeArgs, config: &CliConfig) -> Result<()> {
    let manager = super::site::manager(config);
    let sites: Vec<_> = manager
        .list()?
        .into_iter()
        .filter(|site| site.enabled)
        .collect();
    if sites.is_empty() {
        anyhow::bail!(
            "no enabled site in {}; create one with `ferris site new <name>`",
            manager.sites_root().display()
        );
    }

    // Every started child is killed when this guard drops, including the
    // early return of a later site failing to boot.
    let mut children = Children::default();
    let mut routes: HashMap<String, u16> = HashMap::with_capacity(sites.len() * 2);
    for site in sites {
        let port = free_loopback_port()?;
        let mut child = spawn_site(&args, config, &site.name, port)?;
        wait_until_listening(&mut child, port)
            .with_context(|| format!("site `{}` did not start", site.name))?;

        let host = if site.host_name.trim().is_empty() {
            site.name.clone()
        } else {
            site.host_name.clone()
        };
        let mut keys = vec![normalize_host(&host), site.name.to_ascii_lowercase()];
        keys.sort();
        keys.dedup();
        for key in keys {
            if key.is_empty() {
                continue;
            }
            if let Some(previous) = routes.insert(key.clone(), port) {
                anyhow::bail!(
                    "`{key}` is served by two sites (ports {previous} and {port}); \
                     fix their host_name in sites/<site>/site_config.json"
                );
            }
        }
        tracing::info!(
            site = %site.name,
            host = %host,
            upstream = port,
            "multi-site route registered"
        );
        children.0.push(child);
    }

    let routes = Arc::new(routes);
    let runtime = crate::runtime::server_runtime()?;
    let result = runtime.block_on(serve(args.host, args.port, routes));
    // `children` drops here (also on the accept error path): the process owns
    // its site processes, and a leaked child would keep a pool open after the
    // operator stopped the front door.
    drop(children);
    result
}

/// The site processes, killed on drop.
#[derive(Default)]
struct Children(Vec<Child>);

impl Drop for Children {
    fn drop(&mut self) {
        for child in &mut self.0 {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// One child `ferris serve --site <name>` on a private loopback port.
fn spawn_site(args: &ServeArgs, config: &CliConfig, site: &str, port: u16) -> Result<Child> {
    let exe = std::env::current_exe().context("cannot locate the running ferris binary")?;
    let mut command = Command::new(exe);
    command
        .arg("serve")
        .arg("--site")
        .arg(site)
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    // The parent's config must be the child's: `--config` is only forwarded
    // when it points at a real file, because an explicit missing path is an
    // error in the child while the parent may legitimately run on defaults.
    if config.source.config_path.is_file() {
        command.arg("--config").arg(&config.source.config_path);
    }
    if args.all {
        command.arg("--all");
    } else {
        for (flag, name) in [
            (args.api, "--api"),
            (args.web, "--web"),
            (args.realtime, "--realtime"),
            (args.worker, "--worker"),
            (args.scheduler, "--scheduler"),
        ] {
            if flag {
                command.arg(name);
            }
        }
    }
    for origin in &args.cors_origin {
        command.arg("--cors-origin").arg(origin);
    }
    command.spawn().with_context(|| {
        format!("cannot start the process for site `{site}` (looked for the ferris binary)")
    })
}

/// Bind a loopback port, learn its number, and release it for the child.
///
/// The small window between the release and the child's bind is inherent to
/// "pick a port for someone else"; a collision fails the child's bind and is
/// reported by [`wait_until_listening`], not silently ignored.
fn free_loopback_port() -> Result<u16> {
    let listener = StdTcpListener::bind(("127.0.0.1", 0))?;
    Ok(listener.local_addr()?.port())
}

/// Wait for the child to accept on its port, failing fast if it exited.
fn wait_until_listening(child: &mut Child, port: u16) -> Result<()> {
    let deadline = Instant::now() + START_TIMEOUT;
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait()? {
            anyhow::bail!(
                "the site process exited before listening on 127.0.0.1:{port} ({status}); \
                 see its log above"
            );
        }
        if std::net::TcpStream::connect_timeout(
            &format!("127.0.0.1:{port}")
                .parse()
                .context("invalid loopback address")?,
            Duration::from_millis(250),
        )
        .is_ok()
        {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    anyhow::bail!("timed out waiting for 127.0.0.1:{port}")
}

/// Accept connections and hand each one to the site its `Host` names.
async fn serve(host: String, port: u16, routes: Arc<HashMap<String, u16>>) -> Result<()> {
    let listener = TcpListener::bind((host.as_str(), port))
        .await
        .with_context(|| format!("cannot bind {host}:{port}"))?;
    tracing::info!(
        address = %listener.local_addr()?,
        routes = routes.len(),
        "multi-site dispatcher listening"
    );
    // SIGINT and SIGTERM both mean "stop": the second is what `docker stop` and
    // systemd send, and without it the parent dies before the guard can kill
    // the site processes. SIGKILL still leaks them; no user-space code can run
    // there, so the operator should use one of the two graceful signals.
    let shutdown = async {
        #[cfg(unix)]
        {
            match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
                Ok(mut terminate) => {
                    tokio::select! {
                        _ = tokio::signal::ctrl_c() => {}
                        _ = terminate.recv() => {}
                    }
                }
                // Without a SIGTERM handler, Ctrl+C still shuts down cleanly;
                // the alternative (failing the accept loop) would be worse.
                Err(error) => {
                    tracing::warn!(%error, "cannot install the SIGTERM handler");
                    let _ = tokio::signal::ctrl_c().await;
                }
            }
        }
        #[cfg(not(unix))]
        {
            let _ = tokio::signal::ctrl_c().await;
        }
    };
    tokio::pin!(shutdown);
    loop {
        tokio::select! {
            () = &mut shutdown => {
                tracing::info!("shutting down the multi-site dispatcher");
                return Ok(());
            }
            accepted = listener.accept() => {
                let (stream, peer) = accepted?;
                let routes = Arc::clone(&routes);
                tokio::spawn(async move {
                    if let Err(error) = forward(stream, routes).await {
                        tracing::debug!(%peer, %error, "connection closed");
                    }
                });
            }
        }
    }
}

/// Read the request head, choose the upstream, and splice the connection.
async fn forward(mut client: TcpStream, routes: Arc<HashMap<String, u16>>) -> Result<()> {
    let Some(head) = read_head(&mut client).await? else {
        return Ok(());
    };
    // A TLS ClientHello has no cleartext Host. The dispatcher sits behind the
    // TLS terminator; saying so is better than an opaque reset.
    if head.first() == Some(&0x16) {
        return reject(
            &mut client,
            "400 Bad Request",
            "TLS must terminate before the dispatcher",
        )
        .await;
    }
    // `X-Frappe-Site-Name` wins over `Host` when present: a reverse proxy may
    // forward several hostnames to the same address and name the site
    // explicitly. Only a site in the enabled route table is accepted.
    let Some((key, message)) = route_key(&head) else {
        return reject(&mut client, "400 Bad Request", "missing Host header").await;
    };
    let Some(port) = routes.get(&key) else {
        return reject(&mut client, "421 Misdirected Request", message).await;
    };

    let mut upstream = TcpStream::connect(("127.0.0.1", *port))
        .await
        .with_context(|| format!("cannot reach the site process on port {port}"))?;
    upstream.write_all(&head).await?;
    tokio::io::copy_bidirectional(&mut client, &mut upstream).await?;
    Ok(())
}

/// Read up to the end of the request head, returning the bytes consumed.
///
/// `None` means the peer closed before sending anything (a health probe, a
/// port scan); that is not an error worth logging.
async fn read_head(client: &mut TcpStream) -> Result<Option<Vec<u8>>> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0_u8; 4096];
    loop {
        let read = tokio::time::timeout(HEAD_TIMEOUT, client.read(&mut chunk))
            .await
            .context("timed out reading the request head")??;
        if read == 0 {
            return Ok(None);
        }
        buffer.extend_from_slice(&chunk[..read]);
        if buffer.windows(4).any(|window| window == b"\r\n\r\n") || buffer.len() >= MAX_HEAD {
            return Ok(Some(buffer));
        }
    }
}

/// The route key and the message to show when it has no site.
///
/// `X-Frappe-Site-Name` takes precedence; a blank header is treated as absent
/// so a proxy that always sets an empty header still routes by `Host`.
fn route_key(head: &[u8]) -> Option<(String, &'static str)> {
    if let Some(name) = site_header(head).filter(|name| !name.trim().is_empty()) {
        return Some((
            normalize_host(&name),
            "no enabled site is configured for this X-Frappe-Site-Name",
        ));
    }
    let host = host_header(head)?;
    Some((normalize_host(&host), "no site is configured for this Host"))
}

/// The `Host` value of a raw request head.
fn host_header(head: &[u8]) -> Option<String> {
    request_header(head, "host")
}

/// The `X-Frappe-Site-Name` value of a raw request head, if any.
fn site_header(head: &[u8]) -> Option<String> {
    request_header(head, "x-frappe-site-name")
}

/// One header from a raw request head, case-insensitive, ignoring the request
/// line and stopping at the blank line.
fn request_header(head: &[u8], wanted: &str) -> Option<String> {
    let text = String::from_utf8_lossy(head);
    for line in text.split("\r\n").skip(1) {
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case(wanted)
        {
            let value = value.trim();
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

/// Lowercase the host and drop the `:port` a client may append.
fn normalize_host(host: &str) -> String {
    let host = host.trim().to_ascii_lowercase();
    match host.rsplit_once(':') {
        Some((name, port)) if !name.is_empty() && port.chars().all(|c| c.is_ascii_digit()) => {
            name.to_string()
        }
        _ => host,
    }
}

async fn reject(client: &mut TcpStream, status: &str, message: &str) -> Result<()> {
    let response = format!(
        "HTTP/1.1 {status}\r\ncontent-type: text/plain; charset=utf-8\r\n\
         content-length: {}\r\nconnection: close\r\n\r\n{message}",
        message.len()
    );
    client.write_all(response.as_bytes()).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::{host_header, normalize_host, route_key, site_header};

    #[test]
    fn host_header_is_case_insensitive_and_ignores_the_request_line() {
        let head = b"GET / HTTP/1.1\r\nHost: ERP.Example.com:8000\r\n\r\n";
        assert_eq!(host_header(head).as_deref(), Some("ERP.Example.com:8000"));
    }

    #[test]
    fn a_missing_host_is_none() {
        assert_eq!(host_header(b"GET / HTTP/1.0\r\n\r\n"), None);
    }

    #[test]
    fn x_frappe_site_name_is_read_case_insensitively() {
        let head = b"GET / HTTP/1.1\r\nHost: proxy.local\r\n\
                     X-Frappe-Site-Name: ERP.Example.com\r\n\r\n";
        assert_eq!(site_header(head).as_deref(), Some("ERP.Example.com"));
        assert_eq!(
            site_header(b"GET / HTTP/1.1\r\nx-frappe-site-name: acme\r\n\r\n").as_deref(),
            Some("acme")
        );
        assert_eq!(site_header(b"GET / HTTP/1.1\r\nHost: acme\r\n\r\n"), None);
    }

    /// The header chooses the enabled site even when the proxy forwards a
    /// different `Host`; an unknown name is not routed anywhere.
    #[test]
    fn the_site_header_overrides_host_but_only_for_a_routed_site() {
        let routes: HashMap<String, u16> =
            HashMap::from([("erp.example.com".to_string(), 9001_u16)]);
        let head = b"GET / HTTP/1.1\r\nHost: proxy.internal\r\n\
                     X-Frappe-Site-Name: ERP.example.com\r\n\r\n";
        let (key, _) = route_key(head).expect("the request names a site");
        assert_eq!(routes.get(&key), Some(&9001));

        let disabled = b"GET / HTTP/1.1\r\nHost: proxy.internal\r\n\
                         X-Frappe-Site-Name: disabled.example.com\r\n\r\n";
        let (key, message) = route_key(disabled).expect("the request names a site");
        assert!(routes.get(&key).is_none());
        assert!(message.contains("X-Frappe-Site-Name"), "{message}");

        // A blank header falls back to Host.
        let blank = b"GET / HTTP/1.1\r\nHost: erp.example.com\r\n\
                      X-Frappe-Site-Name:   \r\n\r\n";
        let (key, _) = route_key(blank).expect("Host still names a site");
        assert_eq!(routes.get(&key), Some(&9001));
    }

    #[test]
    fn normalize_drops_a_numeric_port_and_lowercases() {
        assert_eq!(normalize_host("ERP.Example.com:8000"), "erp.example.com");
        assert_eq!(normalize_host("localhost"), "localhost");
        // An IPv6 literal keeps its brackets and colons; only a trailing
        // numeric port is stripped.
        assert_eq!(normalize_host("[::1]:8000"), "[::1]");
        assert_eq!(normalize_host("[::1]"), "[::1]");
    }
}

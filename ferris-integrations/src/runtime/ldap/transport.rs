//! The real LDAP transport: `ldap3` over tokio, behind the `ldap` feature.
//!
//! One `authenticate` call opens a connection, performs the bind (directly as
//! the user, or as the service account then as the user), searches for the
//! mapped attributes and disconnects. `ldap://` and `ldaps://` are both
//! supported; `start_tls` upgrades an `ldap://` connection. Every operation is
//! bounded by `LDAP Settings.timeout_seconds`, so an unresponsive directory
//! answers [`LdapError::Timeout`] instead of hanging a login worker.
//!
//! Nothing in this module logs the submitted password, the bind password or
//! the raw diagnostic text returned by the directory.

use std::time::Duration;

use ldap3::{Ldap, LdapConnAsync, LdapConnSettings, Scope, SearchEntry};

use super::{LdapConfig, LdapConnector, LdapError, LdapIdentity};

/// The production [`LdapConnector`].
#[derive(Debug, Default, Clone, Copy)]
pub struct Ldap3Connector;

#[async_trait::async_trait]
impl LdapConnector for Ldap3Connector {
    async fn authenticate(
        &self,
        config: &LdapConfig,
        username: &str,
        password: &str,
    ) -> std::result::Result<LdapIdentity, LdapError> {
        config.validate()?;
        let timeout = Duration::from_secs(config.timeout_seconds);
        let settings = LdapConnSettings::new()
            .set_conn_timeout(timeout)
            .set_starttls(config.start_tls);
        let (conn, ldap) = LdapConnAsync::with_settings(settings, &config.server_url)
            .await
            .map_err(|error| LdapError::Network(error.to_string()))?;
        // `ldap3`'s connection half must be driven on tokio for the `Ldap`
        // handle to make progress. The driver only logs a transport error; it
        // never sees a credential.
        let driver = tokio::spawn(async move {
            if let Err(error) = conn.drive().await {
                tracing::debug!(%error, "LDAP connection closed with an error");
            }
        });
        let result = tokio::time::timeout(
            timeout,
            authenticate_session(ldap, config, username, password),
        )
        .await;
        driver.abort();
        result.unwrap_or(Err(LdapError::Timeout(config.timeout_seconds)))
    }
}

async fn authenticate_session(
    mut ldap: Ldap,
    config: &LdapConfig,
    username: &str,
    password: &str,
) -> std::result::Result<LdapIdentity, LdapError> {
    let result = authenticate_bound(&mut ldap, config, username, password).await;
    let _ = ldap.unbind().await;
    result
}

async fn authenticate_bound(
    ldap: &mut Ldap,
    config: &LdapConfig,
    username: &str,
    password: &str,
) -> std::result::Result<LdapIdentity, LdapError> {
    if config.binds_as_user() {
        bind(ldap, &config.user_dn(username), password).await?;
        // A directory may forbid a user from searching (or the search base may
        // be outside their read scope). The bind is already proof enough; an
        // unreadable search degrades to the submitted username instead of
        // turning a valid password into a failure.
        let entry = match search_entries(ldap, config, username).await {
            Ok(mut entries) => match entries.len() {
                0 => None,
                1 => entries.pop(),
                _ => {
                    return Err(LdapError::AmbiguousUser(config.user_filter(username)));
                }
            },
            Err(error) => {
                tracing::debug!(%error, "LDAP search after a successful user bind failed");
                None
            }
        };
        return Ok(identity_from_entry(config, username, entry.as_ref()));
    }

    let service_password = config.bind_password().ok_or_else(|| {
        LdapError::InvalidConfig(
            "bind_password is required when bind_dn is a service account".to_string(),
        )
    })?;
    bind(ldap, &config.bind_dn, service_password).await?;
    let mut entries = search_entries(ldap, config, username).await?;
    let entry = match entries.len() {
        0 => return Err(LdapError::Rejected),
        1 => entries.pop().expect("one entry"),
        _ => return Err(LdapError::AmbiguousUser(config.user_filter(username))),
    };
    // The service account only finds the entry; the submitted password proves
    // the user. Bind again with the entry's own DN.
    bind(ldap, &entry.dn, password).await?;
    Ok(identity_from_entry(config, username, Some(&entry)))
}

async fn bind(ldap: &mut Ldap, dn: &str, password: &str) -> std::result::Result<(), LdapError> {
    let result = ldap
        .simple_bind(dn, password)
        .await
        .map_err(|error| LdapError::Protocol(error.to_string()))?;
    if result.rc == 0 {
        Ok(())
    } else if result.rc == 49 {
        // invalidCredentials: the one case that is a credential refusal, not a
        // server/protocol fault.
        Err(LdapError::Rejected)
    } else {
        Err(LdapError::Protocol(format!(
            "bind failed with result code {}",
            result.rc
        )))
    }
}

async fn search_entries(
    ldap: &mut Ldap,
    config: &LdapConfig,
    username: &str,
) -> std::result::Result<Vec<SearchEntry>, LdapError> {
    let mut attrs = vec![
        config.username_attribute.clone(),
        config.email_attribute.clone(),
        config.first_name_attribute.clone(),
        config.last_name_attribute.clone(),
    ];
    attrs.retain(|attr| !attr.is_empty());
    if attrs.is_empty() {
        attrs.push("uid".to_string());
    }
    let result = ldap
        .search(
            &config.search_base(username),
            Scope::Subtree,
            &config.user_filter(username),
            attrs,
        )
        .await
        .map_err(|error| LdapError::Protocol(error.to_string()))?;
    if result.1.rc != 0 {
        return Err(LdapError::Protocol(format!(
            "search failed with result code {}",
            result.1.rc
        )));
    }
    Ok(result.0.into_iter().map(SearchEntry::construct).collect())
}

fn identity_from_entry(
    config: &LdapConfig,
    username: &str,
    entry: Option<&SearchEntry>,
) -> LdapIdentity {
    let attr = |name: &str| {
        if name.is_empty() {
            return None;
        }
        entry.and_then(|entry| {
            entry
                .attrs
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .and_then(|(_, values)| values.first())
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
        })
    };
    let user = attr(&config.username_attribute)
        .or_else(|| attr("uid"))
        .unwrap_or_else(|| username.to_string());
    LdapIdentity {
        user,
        email: attr(&config.email_attribute),
        first_name: attr(&config.first_name_attribute),
        last_name: attr(&config.last_name_attribute),
        roles: config.default_role.iter().cloned().collect(),
    }
}

#[cfg(test)]
mod tests {
    //! Loopback LDAP server: enough BER to answer a simple bind, a subtree
    //! search and an unbind. It proves the client path (URL, timeout, bind
    //! result handling, entry mapping) without an external directory. A real
    //! bind against AD/OpenLDAP is not exercised by the test suite.

    use std::io;
    use std::time::Duration;

    use ferris_core::secret::SecretValue;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    use super::*;
    use crate::runtime::ldap::{LdapConfig, LdapError};

    fn config(url: &str, bind_dn: &str) -> LdapConfig {
        LdapConfig {
            server_url: url.to_string(),
            bind_dn: bind_dn.to_string(),
            bind_password: None,
            base_dn: "dc=example,dc=com".to_string(),
            user_search_filter: "(&(objectClass=person)(uid={username}))".to_string(),
            username_attribute: "uid".to_string(),
            email_attribute: "mail".to_string(),
            first_name_attribute: "givenName".to_string(),
            last_name_attribute: "sn".to_string(),
            default_role: Some("LDAP User".to_string()),
            enabled: true,
            start_tls: false,
            timeout_seconds: 2,
            allow_local_fallback: false,
            auto_create_user: true,
        }
    }

    #[allow(clippy::cast_possible_truncation)] // test messages are well under 256 bytes
    fn tlv(tag: u8, content: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(content.len() + 4);
        out.push(tag);
        if content.len() >= 128 {
            out.push(0x81);
        }
        out.push(content.len() as u8);
        out.extend_from_slice(content);
        out
    }

    fn ldap_message(id: u8, op: &[u8]) -> Vec<u8> {
        let mut content = tlv(0x02, &[id]);
        content.extend_from_slice(op);
        tlv(0x30, &content)
    }

    fn bind_response(id: u8, rc: u8) -> Vec<u8> {
        let mut op = tlv(0x0a, &[rc]);
        op.extend(tlv(0x04, &[]));
        op.extend(tlv(0x04, &[]));
        ldap_message(id, &tlv(0x61, &op))
    }

    fn search_entry(id: u8, dn: &str, attrs: &[(&str, &str)]) -> Vec<u8> {
        let mut content = tlv(0x04, dn.as_bytes());
        let mut list = Vec::new();
        for (name, value) in attrs {
            let mut attr = tlv(0x04, name.as_bytes());
            attr.extend(tlv(0x31, &tlv(0x04, value.as_bytes())));
            list.extend(tlv(0x30, &attr));
        }
        content.extend(tlv(0x30, &list));
        ldap_message(id, &tlv(0x64, &content))
    }

    fn search_done(id: u8) -> Vec<u8> {
        let mut op = tlv(0x0a, &[0]);
        op.extend(tlv(0x04, &[]));
        op.extend(tlv(0x04, &[]));
        ldap_message(id, &tlv(0x65, &op))
    }

    fn parse_len(buf: &[u8], offset: usize) -> Option<(usize, usize)> {
        let first = *buf.get(offset)?;
        if first & 0x80 == 0 {
            Some((usize::from(first), 1))
        } else {
            let count = usize::from(first & 0x7f);
            let mut length = 0usize;
            for byte in buf.get(offset + 1..offset + 1 + count)? {
                length = (length << 8) | usize::from(*byte);
            }
            Some((length, 1 + count))
        }
    }

    fn message_parts(msg: &[u8]) -> Option<(u8, u8)> {
        let (_, header) = parse_len(msg, 1)?;
        let mut offset = 1 + header;
        if *msg.get(offset)? != 0x02 {
            return None;
        }
        let (id_len, id_header) = parse_len(msg, offset + 1)?;
        let id = *msg.get(offset + 1 + id_header)?;
        offset += 1 + id_header + id_len;
        Some((id, *msg.get(offset)?))
    }

    async fn read_message(stream: &mut TcpStream) -> io::Result<Vec<u8>> {
        let mut head = [0u8; 2];
        stream.read_exact(&mut head).await?;
        let (length, _) = parse_len(&head, 1)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "bad length"))?;
        let mut body = vec![0u8; length];
        stream.read_exact(&mut body).await?;
        let mut message = head.to_vec();
        message.extend(body);
        Ok(message)
    }

    struct MockDirectory {
        url: String,
        handle: tokio::task::JoinHandle<()>,
    }

    impl Drop for MockDirectory {
        fn drop(&mut self) {
            self.handle.abort();
        }
    }

    async fn mock_directory(
        bind_rc: u8,
        entry: Option<Vec<(&'static str, &'static str)>>,
        answer: bool,
    ) -> MockDirectory {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let handle = tokio::spawn(async move {
            let Ok((mut stream, _)) = listener.accept().await else {
                return;
            };
            if !answer {
                // An unresponsive server: the client must time out rather than
                // hold the login worker.
                tokio::time::sleep(Duration::from_secs(30)).await;
                return;
            }
            while let Ok(message) = read_message(&mut stream).await {
                let Some((id, op)) = message_parts(&message) else {
                    break;
                };
                match op {
                    0x60 => {
                        if stream.write_all(&bind_response(id, bind_rc)).await.is_err() {
                            break;
                        }
                    }
                    0x63 => {
                        if let Some(attrs) = &entry {
                            let mut response =
                                search_entry(id, "uid=ada,ou=people,dc=example,dc=com", attrs);
                            response.extend(search_done(id));
                            if stream.write_all(&response).await.is_err() {
                                break;
                            }
                        } else {
                            let done = search_done(id);
                            if stream.write_all(&done).await.is_err() {
                                break;
                            }
                        }
                    }
                    _ => break,
                }
            }
        });
        MockDirectory {
            url: format!("ldap://{addr}"),
            handle,
        }
    }

    #[tokio::test]
    async fn a_direct_bind_maps_the_search_entry() {
        let mock = mock_directory(
            0,
            Some(vec![
                ("uid", "ada"),
                ("mail", "ada@example.com"),
                ("givenName", "Ada"),
                ("sn", "Lovelace"),
            ]),
            true,
        )
        .await;
        let config = config(&mock.url, "uid={0},ou=people,dc=example,dc=com");
        let identity = Ldap3Connector
            .authenticate(&config, "ada", "directory-password")
            .await
            .expect("authenticate");
        assert_eq!(identity.user, "ada");
        assert_eq!(identity.email.as_deref(), Some("ada@example.com"));
        assert_eq!(identity.full_name().as_deref(), Some("Ada Lovelace"));
        assert_eq!(identity.roles, vec!["LDAP User".to_string()]);
    }

    #[tokio::test]
    async fn a_service_bind_searches_then_binds_the_user_dn() {
        let mock = mock_directory(
            0,
            Some(vec![("uid", "ada"), ("mail", "ada@example.com")]),
            true,
        )
        .await;
        let mut config = config(&mock.url, "cn=service,dc=example,dc=com");
        config.bind_password = Some(SecretValue::new("service-password"));
        let identity = Ldap3Connector
            .authenticate(&config, "ada", "directory-password")
            .await
            .expect("authenticate");
        assert_eq!(identity.user, "ada");
        assert_eq!(identity.email.as_deref(), Some("ada@example.com"));
    }

    #[tokio::test]
    async fn invalid_credentials_are_a_typed_rejection() {
        let mock = mock_directory(49, None, true).await;
        let config = config(&mock.url, "uid={0},ou=people,dc=example,dc=com");
        let error = Ldap3Connector
            .authenticate(&config, "ada", "wrong")
            .await
            .expect_err("rejected");
        assert_eq!(error, LdapError::Rejected);
    }

    #[tokio::test]
    async fn an_unresponsive_directory_times_out() {
        let mock = mock_directory(0, None, false).await;
        let mut config = config(&mock.url, "uid={0},ou=people,dc=example,dc=com");
        config.timeout_seconds = 1;
        let error = Ldap3Connector
            .authenticate(&config, "ada", "password")
            .await
            .expect_err("timeout");
        assert_eq!(error, LdapError::Timeout(1));
    }

    #[tokio::test]
    async fn an_invalid_url_is_rejected_before_connecting() {
        let config = config("http://directory.example", "uid={0},dc=example,dc=com");
        let error = Ldap3Connector
            .authenticate(&config, "ada", "password")
            .await
            .expect_err("invalid url");
        assert!(matches!(error, LdapError::InvalidUrl(_)), "{error:?}");
    }
}

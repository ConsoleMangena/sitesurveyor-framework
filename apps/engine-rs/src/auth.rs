//! Who may call the engine, and as whom.
//!
//! Two credentials are accepted:
//!
//! 1. the shared secret in `ENGINE_API_TOKEN`, which is what an operator uses
//!    from a terminal and what a deployment puts in the desktop's engine field;
//! 2. a Supabase access token, so a signed-in visitor's own session is what the
//!    browser Sandbox presents — no one is asked to hold the operator's secret.
//!
//! The session token is verified against the project's published JWKS (ES256):
//! the signature, the expiry, the audience and the issuer. It is *not* yet used
//! to choose a workspace — every valid session reaches the same state directory
//! — which is the next step before this engine serves more than one tenant.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{decode, decode_header, Algorithm, DecodingKey, Validation};
use serde_json::Value;

/// How long a fetched JWKS is reused. Supabase rotates keys rarely; an hour
/// keeps a busy Sandbox from asking the auth server on every request.
const JWKS_TTL: Duration = Duration::from_secs(3600);

/// The project this engine trusts, and the claims it insists on.
pub struct Verifier {
    jwks_url: String,
    issuer: String,
    audience: String,
    client: reqwest::Client,
    cache: Mutex<Option<(JwkSet, Instant)>>,
}

/// Why a token was not accepted, in the operator's terms.
#[derive(Debug)]
pub enum Rejection {
    Malformed(String),
    UnknownKey,
    Invalid(String),
    Unavailable(String),
}

impl std::fmt::Display for Rejection {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Rejection::Malformed(detail) => write!(formatter, "not a JWT: {detail}"),
            Rejection::UnknownKey => {
                write!(formatter, "signed with a key this project does not publish")
            }
            Rejection::Invalid(detail) => write!(formatter, "rejected: {detail}"),
            Rejection::Unavailable(detail) => {
                write!(formatter, "cannot reach the auth server: {detail}")
            }
        }
    }
}

impl Verifier {
    /// The verifier for `supabase_url`, e.g. `https://project.supabase.co`.
    pub fn new(supabase_url: &str, audience: &str) -> Self {
        let base = supabase_url.trim_end_matches('/');
        Self {
            jwks_url: format!("{base}/auth/v1/.well-known/jwks.json"),
            issuer: format!("{base}/auth/v1"),
            audience: audience.to_string(),
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .build()
                .unwrap_or_default(),
            cache: Mutex::new(None),
        }
    }

    async fn jwks(&self) -> Result<JwkSet, Rejection> {
        if let Some((keys, fetched)) = self.cache.lock().expect("jwks lock").as_ref() {
            if fetched.elapsed() < JWKS_TTL {
                return Ok(keys.clone());
            }
        }

        let response = self
            .client
            .get(&self.jwks_url)
            .send()
            .await
            .map_err(|error| Rejection::Unavailable(error.to_string()))?;
        if !response.status().is_success() {
            return Err(Rejection::Unavailable(format!(
                "{} answered HTTP {}",
                self.jwks_url,
                response.status()
            )));
        }
        let keys: JwkSet = response
            .json()
            .await
            .map_err(|error| Rejection::Unavailable(format!("the JWKS did not parse: {error}")))?;

        *self.cache.lock().expect("jwks lock") = Some((keys.clone(), Instant::now()));
        Ok(keys)
    }

    /// Verify a Supabase access token, and return its claims.
    pub async fn verify(&self, token: &str) -> Result<Value, Rejection> {
        let header =
            decode_header(token).map_err(|error| Rejection::Malformed(error.to_string()))?;
        if header.alg != Algorithm::ES256 {
            return Err(Rejection::Malformed(format!(
                "signed with {:?}; this project publishes ES256",
                header.alg
            )));
        }

        let keys = self.jwks().await?;
        let key = match &header.kid {
            Some(kid) => keys
                .keys
                .iter()
                .find(|key| key.common.key_id.as_deref() == Some(kid.as_str())),
            None => keys.keys.first(),
        }
        .ok_or(Rejection::UnknownKey)?;

        let decoding = DecodingKey::from_jwk(key)
            .map_err(|error| Rejection::Invalid(format!("unusable key: {error}")))?;
        let mut validation = Validation::new(Algorithm::ES256);
        validation.set_audience(&[self.audience.as_str()]);
        validation.set_issuer(&[self.issuer.as_str()]);
        validation.validate_exp = true;

        decode::<Value>(token, &decoding, &validation)
            .map(|data| data.claims)
            .map_err(|error| Rejection::Invalid(error.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_jwks_url_and_issuer_follow_the_project_url() {
        let verifier = Verifier::new("https://example.supabase.co/", "authenticated");
        assert_eq!(
            verifier.jwks_url,
            "https://example.supabase.co/auth/v1/.well-known/jwks.json"
        );
        assert_eq!(verifier.issuer, "https://example.supabase.co/auth/v1");
        assert_eq!(verifier.audience, "authenticated");
    }

    #[tokio::test]
    async fn a_token_that_is_not_a_jwt_is_refused_before_any_network_call() {
        let verifier = Verifier::new("https://example.supabase.co", "authenticated");
        let rejection = verifier.verify("not-a-token").await.expect_err("refused");
        assert!(matches!(rejection, Rejection::Malformed(_)), "{rejection}");
    }
}

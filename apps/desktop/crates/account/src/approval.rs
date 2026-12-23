use crate::{
    api::{Cloud, Token, send},
    error::{Problem, Result},
    links::DeviceLink,
};
use serde::Deserialize;
use serde_json::json;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Decision {
    Approve,
    Deny,
}
pub(crate) enum Approval {
    Review(DeviceLink),
    Failed(DeviceLink, Decision, Problem),
    Finished(Decision),
    Mismatch,
}

#[derive(Deserialize)]
struct Claim {
    user_code: String,
    status: String,
}
impl Claim {
    fn check(&self, code: &str) -> Result<()> {
        if self.user_code != code {
            return Err(Problem::InvalidCode);
        }
        if self.status != "pending" {
            return Err(Problem::Processed);
        }
        Ok(())
    }
}
impl DeviceLink {
    pub async fn respond(self, cloud: Cloud, token: Token, decision: Decision) -> Result<()> {
        if self.origin != cloud.origin {
            return Err(Problem::Origin);
        }
        // Even the GET claims the code. Never issue it until the user decides.
        let claim: Claim = send(
            cloud
                .get("/api/auth/device", &token)
                .query(&[("user_code", &self.code)]),
        )
        .await?
        .decode()?;
        claim.check(&self.code)?;
        let path = match decision {
            Decision::Approve => "/api/auth/device/approve",
            Decision::Deny => "/api/auth/device/deny",
        };
        #[derive(Deserialize)]
        struct Response {
            success: bool,
        }
        let result: Response = send(
            token
                .auth(cloud.post(path))
                .json(&json!({"userCode":self.code})),
        )
        .await?
        .decode()?;
        if !result.success {
            return Err(Problem::Response);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_claim_must_match_and_still_be_pending() {
        for (code, status, expected) in [
            ("ABC", "pending", Ok(())),
            ("ABC", "approved", Err(Problem::Processed)),
            ("XYZ", "pending", Err(Problem::InvalidCode)),
        ] {
            let claim: Claim =
                serde_json::from_value(json!({"user_code":code,"status":status})).unwrap();
            assert_eq!(claim.check("ABC"), expected);
        }
    }
}

//! Rust core for the AI player. Intentionally empty until the integration spike
//! (NAPI-RS vs local IPC vs all-TypeScript) picks the boundary; see docs/ARCHITECTURE.md.

/// Contract version shared with the TypeScript adapter once a boundary exists.
pub const CONTRACT_VERSION: u32 = 0;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contract_version_is_unreleased() {
        assert_eq!(CONTRACT_VERSION, 0);
    }
}

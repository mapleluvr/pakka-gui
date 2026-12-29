use pakka_gui_host_core::{
    management::ManagementGrant,
    vault::{CredentialVault, MemoryVault},
};
fn grant() -> serde_json::Value {
    serde_json::json!({"targetId":"original-session","endpoint":"https://localhost:9443/host-management","certificateSha256":"f69aebec2f718aee2b96bd8d21ecc4f80548727431dfc27654174be0a69cb451","certificatePem":include_str!("fixtures/management-cert.pem"),"loginId":"login-original","token":"A".repeat(43)})
}
#[test]
fn management_grant_binds_tls_target_and_keeps_secret_out_of_public_binding() {
    let value = grant();
    let parsed = ManagementGrant::decode(&serde_json::to_vec(&value).unwrap(), u64::MAX).unwrap();
    assert!(!serde_json::to_string(&parsed.binding)
        .unwrap()
        .contains(&"A".repeat(43)));
    let vault = MemoryVault::default();
    vault.store_token("node", parsed.token, u64::MAX).unwrap();
    assert!(vault.get_valid_token("node", 1).unwrap().is_some());
    for endpoint in [
        "http://localhost:9443/host-management",
        "https://user@localhost:9443/host-management",
        "https://localhost:9443/other",
        "https://localhost:9443/host-management?token=x",
    ] {
        let mut bad = grant();
        bad["endpoint"] = endpoint.into();
        assert!(ManagementGrant::decode(&serde_json::to_vec(&bad).unwrap(), u64::MAX).is_err());
    }
    let mut changed = grant();
    changed["certificateSha256"] = "0".repeat(64).into();
    assert!(ManagementGrant::decode(&serde_json::to_vec(&changed).unwrap(), u64::MAX).is_err());
    vault.revoke_token("node").unwrap();
    assert!(vault.get_valid_token("node", 1).unwrap().is_none());
}

//! Fisc profile: the company name of a vault, set on chain by the vault's owner,
//! and the register of every named vault.
//!
//! Only the vault's current owner (an account, or the council by proposal) can
//! set the name, so the name the dashboard and the Telegram bot show is one the
//! owners signed. Naming a vault the first time also registers it: the agent's
//! rounds read `vaults` to find every vault to serve, and the dashboard reads
//! `vaults_of(owner)` to list a founder's companies on any device. One contract
//! serves every Fisc vault.
#![no_std]

use soroban_sdk::{contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, Address, Env, String, Vec};

#[contractclient(name = "VaultClient")]
pub trait Owned {
    fn owner(env: Env) -> Address;
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum ProfileError {
    BadName = 1,
}

#[contracttype]
enum Key {
    Name(Address),
    /// How many vaults are registered.
    Count,
    /// The i-th registered vault, in the order they were first named.
    At(u32),
    /// The vaults an owner named (the owner at the time of naming).
    Owned(Address),
}

pub const MAX_NAME: u32 = 64;
/// Most vaults one `vaults` call returns; page with `start`.
pub const PAGE: u32 = 50;
/// Most vaults listed under one owner.
pub const MAX_OWNED: u32 = 50;
const TTL_MIN: u32 = 100_000;
const TTL_BUMP: u32 = 535_000;

#[contract]
pub struct Profile;

#[contractimpl]
impl Profile {
    /// Set the vault's company name (1 to 64 bytes). Only the vault's owner.
    pub fn set_name(env: Env, vault: Address, name: String) {
        if name.len() == 0 || name.len() > MAX_NAME {
            panic_with_error!(&env, ProfileError::BadName);
        }
        let owner = VaultClient::new(&env, &vault).owner();
        owner.require_auth();
        let st = env.storage().persistent();
        let key = Key::Name(vault.clone());
        if !st.has(&key) {
            // First naming: add the vault to the register and to its owner's list.
            let n: u32 = st.get(&Key::Count).unwrap_or(0);
            st.set(&Key::At(n), &vault);
            st.extend_ttl(&Key::At(n), TTL_MIN, TTL_BUMP);
            st.set(&Key::Count, &(n + 1));
            let ok = Key::Owned(owner.clone());
            let mut mine: Vec<Address> = st.get(&ok).unwrap_or(Vec::new(&env));
            if mine.len() < MAX_OWNED {
                mine.push_back(vault.clone());
                st.set(&ok, &mine);
                st.extend_ttl(&ok, TTL_MIN, TTL_BUMP);
            }
            env.events().publish((symbol_short!("register"), owner), vault.clone());
        }
        if st.has(&Key::Count) {
            st.extend_ttl(&Key::Count, TTL_MIN, TTL_BUMP);
        }
        st.set(&key, &name);
        st.extend_ttl(&key, TTL_MIN, TTL_BUMP);
        env.events().publish((symbol_short!("name"), vault), name);
    }

    pub fn name(env: Env, vault: Address) -> Option<String> {
        env.storage().persistent().get(&Key::Name(vault))
    }

    pub fn count(env: Env) -> u32 {
        env.storage().persistent().get(&Key::Count).unwrap_or(0)
    }

    /// Registered vaults from `start`, at most `PAGE` of them.
    pub fn vaults(env: Env, start: u32) -> Vec<Address> {
        let st = env.storage().persistent();
        let n: u32 = st.get(&Key::Count).unwrap_or(0);
        let mut out = Vec::new(&env);
        let mut i = start;
        while i < n && out.len() < PAGE {
            if let Some(v) = st.get::<_, Address>(&Key::At(i)) {
                out.push_back(v);
            }
            i += 1;
        }
        out
    }

    /// The vaults this account named as their owner.
    pub fn vaults_of(env: Env, owner: Address) -> Vec<Address> {
        env.storage().persistent().get(&Key::Owned(owner)).unwrap_or(Vec::new(&env))
    }
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use fisc_vault::{Fisc, Policy};
    use soroban_sdk::testutils::{Address as _, MockAuth, MockAuthInvoke};
    use soroban_sdk::IntoVal;

    fn setup() -> (Env, Address, Address, ProfileClient<'static>) {
        let env = Env::default();
        let owner = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
        let policy = Policy { per_payment_cap: 1, daily_cap: 1, cash_buffer: 0 };
        let vault = env.register(Fisc, (owner.clone(), Address::generate(&env), 2_000_000_000u64, Option::<Address>::None, token, policy));
        let id = env.register(Profile, ());
        (env.clone(), owner, vault, ProfileClient::new(&env, &id))
    }

    fn try_set(env: &Env, who: &Address, c: &ProfileClient<'static>, vault: &Address, name: &String) -> bool {
        c.mock_auths(&[MockAuth { address: who, invoke: &MockAuthInvoke { contract: &c.address, fn_name: "set_name", args: (vault.clone(), name.clone()).into_val(env), sub_invokes: &[] } }])
            .try_set_name(vault, name)
            .is_ok()
    }

    #[test]
    fn the_owner_names_and_renames() {
        let (env, owner, vault, c) = setup();
        assert_eq!(c.name(&vault), None);
        let n = String::from_str(&env, "Northwind Ltd");
        assert!(try_set(&env, &owner, &c, &vault, &n));
        assert_eq!(c.name(&vault), Some(n));
        let m = String::from_str(&env, "Northwind Group");
        assert!(try_set(&env, &owner, &c, &vault, &m));
        assert_eq!(c.name(&vault), Some(m));
        // Renaming does not register it twice.
        assert_eq!(c.count(), 1);
        assert_eq!(c.vaults(&0), soroban_sdk::vec![&env, vault.clone()]);
        assert_eq!(c.vaults_of(&owner), soroban_sdk::vec![&env, vault]);
    }

    #[test]
    fn the_register_lists_every_named_vault_and_each_owners() {
        let (env, owner, vault, c) = setup();
        let other = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
        let policy = Policy { per_payment_cap: 1, daily_cap: 1, cash_buffer: 0 };
        let vault2 = env.register(Fisc, (other.clone(), Address::generate(&env), 2_000_000_000u64, Option::<Address>::None, token, policy));
        let a = String::from_str(&env, "Acme");
        let b = String::from_str(&env, "Beta");
        assert!(try_set(&env, &owner, &c, &vault, &a));
        assert!(try_set(&env, &other, &c, &vault2, &b));
        assert_eq!(c.count(), 2);
        assert_eq!(c.vaults(&0), soroban_sdk::vec![&env, vault.clone(), vault2.clone()]);
        assert_eq!(c.vaults(&1), soroban_sdk::vec![&env, vault2.clone()]);
        assert_eq!(c.vaults_of(&owner), soroban_sdk::vec![&env, vault]);
        assert_eq!(c.vaults_of(&other), soroban_sdk::vec![&env, vault2]);
    }

    #[test]
    fn nobody_else_can_name_it() {
        let (env, _owner, vault, c) = setup();
        let stranger = Address::generate(&env);
        let n = String::from_str(&env, "Not yours");
        assert!(!try_set(&env, &stranger, &c, &vault, &n));
        assert_eq!(c.name(&vault), None);
        assert_eq!(c.count(), 0);
    }

    #[test]
    fn empty_or_long_names_are_refused() {
        let (env, owner, vault, c) = setup();
        let e = String::from_str(&env, "");
        assert!(!try_set(&env, &owner, &c, &vault, &e));
        let long = String::from_str(&env, &"x".repeat(65));
        assert!(!try_set(&env, &owner, &c, &vault, &long));
    }
}

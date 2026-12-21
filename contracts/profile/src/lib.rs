//! Fisc profile: the company name of a vault, set on chain by the vault's owner.
//!
//! Only the vault's current owner (an account, or the council by proposal) can
//! set it, so the name the dashboard and the Telegram bot show is one the
//! owners signed. One contract serves every Fisc vault.
#![no_std]

use soroban_sdk::{contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, Address, Env, String};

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
}

pub const MAX_NAME: u32 = 64;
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
        VaultClient::new(&env, &vault).owner().require_auth();
        let key = Key::Name(vault.clone());
        env.storage().persistent().set(&key, &name);
        env.storage().persistent().extend_ttl(&key, TTL_MIN, TTL_BUMP);
        env.events().publish((symbol_short!("name"), vault), name);
    }

    pub fn name(env: Env, vault: Address) -> Option<String> {
        env.storage().persistent().get(&Key::Name(vault))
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
    }

    #[test]
    fn nobody_else_can_name_it() {
        let (env, _owner, vault, c) = setup();
        let stranger = Address::generate(&env);
        let n = String::from_str(&env, "Not yours");
        assert!(!try_set(&env, &stranger, &c, &vault, &n));
        assert_eq!(c.name(&vault), None);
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

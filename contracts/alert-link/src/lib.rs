//! Fisc alert link: the vault's owner records, on chain, the hash of a one-time
//! code that links a Telegram chat to the vault.
//!
//! The dashboard makes a random code, the owner signs `link(vault, sha256(code))`
//! (a council-owned vault files it as a proposal), and opens
//! `t.me/<bot>?start=<code>`. The bot accepts that chat only if the code hashes
//! to what is recorded here, so only someone the owner gave the code to can link.
//! No secret is ever on chain; the code is used once.
#![no_std]

use soroban_sdk::{contract, contractclient, contractimpl, contracttype, symbol_short, Address, BytesN, Env};

#[contractclient(name = "VaultClient")]
pub trait Owned {
    fn owner(env: Env) -> Address;
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Link {
    pub code_hash: BytesN<32>,
    pub at: u64,
    pub by: Address,
}

#[contracttype]
enum Key {
    Link(Address),
}

const TTL_MIN: u32 = 100_000;
const TTL_BUMP: u32 = 535_000;

#[contract]
pub struct AlertLink;

#[contractimpl]
impl AlertLink {
    /// Only the vault's current owner (an account or the council) can set its link.
    /// A new link replaces the old one, which unlinks any chat linked with it.
    pub fn link(env: Env, vault: Address, code_hash: BytesN<32>) {
        let owner = VaultClient::new(&env, &vault).owner();
        owner.require_auth();
        let key = Key::Link(vault.clone());
        let l = Link { code_hash: code_hash.clone(), at: env.ledger().timestamp(), by: owner };
        env.storage().persistent().set(&key, &l);
        env.storage().persistent().extend_ttl(&key, TTL_MIN, TTL_BUMP);
        env.events().publish((symbol_short!("link"), vault), code_hash);
    }

    pub fn get(env: Env, vault: Address) -> Option<Link> {
        env.storage().persistent().get(&Key::Link(vault))
    }
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use fisc_vault::{Fisc, Policy};
    use soroban_sdk::testutils::{Address as _, MockAuth, MockAuthInvoke};
    use soroban_sdk::IntoVal;

    fn setup() -> (Env, Address, Address, AlertLinkClient<'static>) {
        let env = Env::default();
        let owner = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
        let policy = Policy { per_payment_cap: 1, daily_cap: 1, cash_buffer: 0 };
        let vault = env.register(Fisc, (owner.clone(), Address::generate(&env), 2_000_000_000u64, Option::<Address>::None, token, policy));
        let id = env.register(AlertLink, ());
        (env.clone(), owner, vault, AlertLinkClient::new(&env, &id))
    }

    #[test]
    fn the_owner_links_and_can_replace_it() {
        let (env, owner, vault, c) = setup();
        let h1 = BytesN::from_array(&env, &[1; 32]);
        c.mock_auths(&[MockAuth { address: &owner, invoke: &MockAuthInvoke { contract: &c.address, fn_name: "link", args: (vault.clone(), h1.clone()).into_val(&env), sub_invokes: &[] } }])
            .link(&vault, &h1);
        assert_eq!(c.get(&vault).unwrap().code_hash, h1);
        assert_eq!(c.get(&vault).unwrap().by, owner);
        let h2 = BytesN::from_array(&env, &[2; 32]);
        c.mock_auths(&[MockAuth { address: &owner, invoke: &MockAuthInvoke { contract: &c.address, fn_name: "link", args: (vault.clone(), h2.clone()).into_val(&env), sub_invokes: &[] } }])
            .link(&vault, &h2);
        assert_eq!(c.get(&vault).unwrap().code_hash, h2);
    }

    #[test]
    fn nobody_else_can_link() {
        let (env, _owner, vault, c) = setup();
        let stranger = Address::generate(&env);
        let h = BytesN::from_array(&env, &[9; 32]);
        let r = c
            .mock_auths(&[MockAuth { address: &stranger, invoke: &MockAuthInvoke { contract: &c.address, fn_name: "link", args: (vault.clone(), h.clone()).into_val(&env), sub_invokes: &[] } }])
            .try_link(&vault, &h);
        assert!(r.is_err());
        assert_eq!(c.get(&vault), None);
    }
}

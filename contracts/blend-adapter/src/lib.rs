#![no_std]
//! Fisc ↔ Blend: lets a Fisc vault lend idle cash in a Blend pool.
//!
//! It speaks the vault's YieldTarget interface (deposit, withdraw, balance)
//! and supplies to one Blend pool for one asset. It supplies in its own name
//! and keeps a ledger of how many Blend shares (bTokens) each depositor owns,
//! so `balance` is shares × Blend's current share price: Blend's interest
//! shows up as the balance grows. Withdrawals are paid by Blend straight to
//! the depositor. The adapter holds no admin key and cannot move anyone's
//! funds except back to their owner.

use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, token, vec, Address, Env, IntoVal,
    Map, Symbol, Vec,
};

// ---- Blend v2 pool types, field for field as in blend-contracts-v2 ----

#[contracttype]
#[derive(Clone, Debug)]
pub struct Request {
    pub request_type: u32,
    pub address: Address,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Positions {
    pub liabilities: Map<u32, i128>,
    pub collateral: Map<u32, i128>,
    pub supply: Map<u32, i128>,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct ReserveConfig {
    pub index: u32,
    pub decimals: u32,
    pub c_factor: u32,
    pub l_factor: u32,
    pub util: u32,
    pub max_util: u32,
    pub r_base: u32,
    pub r_one: u32,
    pub r_two: u32,
    pub r_three: u32,
    pub reactivity: u32,
    pub supply_cap: i128,
    pub enabled: bool,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct ReserveData {
    pub d_rate: i128,
    pub b_rate: i128,
    pub ir_mod: i128,
    pub b_supply: i128,
    pub d_supply: i128,
    pub backstop_credit: i128,
    pub last_time: u64,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Reserve {
    pub asset: Address,
    pub config: ReserveConfig,
    pub data: ReserveData,
    pub scalar: i128,
}

#[contractclient(name = "PoolClient")]
pub trait BlendPool {
    fn submit(env: Env, from: Address, spender: Address, to: Address, requests: Vec<Request>) -> Positions;
    fn get_reserve(env: Env, asset: Address) -> Reserve;
    fn get_positions(env: Env, address: Address) -> Positions;
}

const SUPPLY: u32 = 0;
const WITHDRAW: u32 = 1;
const SCALAR_12: i128 = 1_000_000_000_000;
const DAY_LEDGERS: u32 = 17_280;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    BadAmount = 1,
    Insufficient = 2,
}

#[contracttype]
enum Key {
    Pool,
    Asset,
    Shares(Address),
    TotalShares,
}

fn pool(env: &Env) -> PoolClient<'_> {
    PoolClient::new(env, &env.storage().instance().get::<_, Address>(&Key::Pool).unwrap())
}
fn asset(env: &Env) -> Address {
    env.storage().instance().get(&Key::Asset).unwrap()
}
fn shares(env: &Env, who: &Address) -> i128 {
    env.storage().persistent().get(&Key::Shares(who.clone())).unwrap_or(0)
}
fn set_shares(env: &Env, who: &Address, v: i128) {
    let k = Key::Shares(who.clone());
    env.storage().persistent().set(&k, &v);
    env.storage().persistent().extend_ttl(&k, 30 * DAY_LEDGERS, 60 * DAY_LEDGERS);
    env.storage().instance().extend_ttl(30 * DAY_LEDGERS, 60 * DAY_LEDGERS);
}
fn add_total(env: &Env, d: i128) {
    let t: i128 = env.storage().instance().get(&Key::TotalShares).unwrap_or(0);
    env.storage().instance().set(&Key::TotalShares, &(t + d));
}
/// The adapter's own Blend shares for the asset.
fn held(env: &Env) -> i128 {
    let index = pool(env).get_reserve(&asset(env)).config.index;
    pool(env).get_positions(&env.current_contract_address()).supply.get(index).unwrap_or(0)
}

#[contract]
pub struct BlendAdapter;

#[contractimpl]
impl BlendAdapter {
    pub fn __constructor(env: Env, pool: Address, asset: Address) {
        env.storage().instance().set(&Key::Pool, &pool);
        env.storage().instance().set(&Key::Asset, &asset);
    }

    /// Pull `amount` from `from` and supply it to Blend; `from` is credited the shares Blend minted.
    pub fn deposit(env: Env, from: Address, amount: i128) {
        from.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        let me = env.current_contract_address();
        let a = asset(&env);
        token::Client::new(&env, &a).transfer(&from, &me, &amount);
        let p = pool(&env);
        let before = held(&env); // read first: an authorisation applies to the next contract call
        // Blend pulls the tokens from us inside submit: authorise exactly that transfer,
        // immediately before the submit call it belongs to.
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: a.clone(),
                    fn_name: Symbol::new(&env, "transfer"),
                    args: (me.clone(), p.address.clone(), amount).into_val(&env),
                },
                sub_invocations: Vec::new(&env),
            }),
        ]);
        p.submit(&me, &me, &me, &vec![&env, Request { request_type: SUPPLY, address: a, amount }]);
        let minted = held(&env) - before;
        set_shares(&env, &from, shares(&env, &from) + minted);
        add_total(&env, minted);
        env.events().publish((symbol_short!("supply"), from), (amount, minted));
    }

    /// Have Blend pay `amount` straight to `to`, burning only `to`'s shares.
    pub fn withdraw(env: Env, to: Address, amount: i128) {
        to.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        if amount > Self::balance(env.clone(), to.clone()) {
            panic_with_error!(&env, Error::Insufficient);
        }
        let me = env.current_contract_address();
        let before = held(&env);
        pool(&env).submit(&me, &me, &to, &vec![&env, Request { request_type: WITHDRAW, address: asset(&env), amount }]);
        let burned = before - held(&env);
        let mine = shares(&env, &to);
        if burned > mine {
            panic_with_error!(&env, Error::Insufficient); // would spend someone else's shares
        }
        set_shares(&env, &to, mine - burned);
        add_total(&env, -burned);
        env.events().publish((symbol_short!("withdraw"), to), (amount, burned));
    }

    /// What `of` could withdraw now: their shares at Blend's current share price, rounded down.
    pub fn balance(env: Env, of: Address) -> i128 {
        let b_rate = pool(&env).get_reserve(&asset(&env)).data.b_rate;
        shares(&env, &of) * b_rate / SCALAR_12
    }

    pub fn shares(env: Env, of: Address) -> i128 {
        shares(&env, &of)
    }
    pub fn pool(env: Env) -> Address {
        env.storage().instance().get(&Key::Pool).unwrap()
    }
    pub fn asset(env: Env) -> Address {
        asset(&env)
    }
}

#[cfg(test)]
mod test;
#[cfg(test)]
mod blend_failures;

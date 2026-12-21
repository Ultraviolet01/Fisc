//! A testnet savings account for Fisc's idle cash: deposits earn a fixed
//! yearly rate, paid from a reserve the operator funds. It implements the
//! interface the Fisc vault expects from any yield destination (deposit,
//! withdraw, balance), the same shape a Blend pool adapter would have.
//!
//! It is honest about where interest comes from: the reserve. If the reserve
//! runs dry, withdrawals of interest fail; principal is always held in full.
#![no_std]
#![allow(deprecated)]

use soroban_sdk::{contract, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, token, Address, Env};

const YEAR: i128 = 365 * 24 * 60 * 60;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    BadAmount = 1,
    Insufficient = 2,
    ReserveEmpty = 3,
}

#[contracttype]
#[derive(Clone)]
pub struct Account {
    pub balance: i128,
    pub updated: u64,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Token,
    RateBps,
    Account(Address),
}

#[contract]
pub struct Savings;

fn accrue(env: &Env, a: &Account) -> i128 {
    let rate: i128 = env.storage().instance().get(&Key::RateBps).unwrap();
    let dt = (env.ledger().timestamp().saturating_sub(a.updated)) as i128;
    a.balance + a.balance * rate * dt / (YEAR * 10_000)
}

fn load(env: &Env, who: &Address) -> Account {
    env.storage()
        .persistent()
        .get(&Key::Account(who.clone()))
        .unwrap_or(Account { balance: 0, updated: env.ledger().timestamp() })
}

fn store(env: &Env, who: &Address, balance: i128) {
    let k = Key::Account(who.clone());
    env.storage().persistent().set(&k, &Account { balance, updated: env.ledger().timestamp() });
    env.storage().persistent().extend_ttl(&k, 100_000, 535_000);
}

fn tok(env: &Env) -> token::Client<'_> {
    token::Client::new(env, &env.storage().instance().get::<_, Address>(&Key::Token).unwrap())
}

#[contractimpl]
impl Savings {
    pub fn __constructor(env: Env, token: Address, rate_bps: u32) {
        env.storage().instance().set(&Key::Token, &token);
        env.storage().instance().set(&Key::RateBps, &(rate_bps as i128));
    }

    pub fn deposit(env: Env, from: Address, amount: i128) {
        from.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        tok(&env).transfer(&from, &env.current_contract_address(), &amount);
        let bal = accrue(&env, &load(&env, &from)) + amount;
        store(&env, &from, bal);
        env.events().publish((symbol_short!("deposit"), from), amount);
    }

    pub fn withdraw(env: Env, to: Address, amount: i128) {
        to.require_auth();
        let bal = accrue(&env, &load(&env, &to));
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        if amount > bal {
            panic_with_error!(&env, Error::Insufficient);
        }
        if tok(&env).balance(&env.current_contract_address()) < amount {
            panic_with_error!(&env, Error::ReserveEmpty);
        }
        store(&env, &to, bal - amount);
        tok(&env).transfer(&env.current_contract_address(), &to, &amount);
        env.events().publish((symbol_short!("withdraw"), to), amount);
    }

    pub fn balance(env: Env, of: Address) -> i128 {
        accrue(&env, &load(&env, &of))
    }

    pub fn rate_bps(env: Env) -> u32 {
        env.storage().instance().get::<_, i128>(&Key::RateBps).unwrap() as u32
    }
}

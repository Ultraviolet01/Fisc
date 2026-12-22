//! Fisc risk gate: an investment destination that only takes money when a
//! RISC Zero proof shows the move stays within a value-at-risk limit.
//!
//! 1. `record` (anyone, any time) reads Reflector and keeps the last
//!    `MAX_POINTS` prices of the asset on chain, plus a hash chain of every
//!    price it has ever recorded.
//! 2. Off chain, `fisc-prove` computes the VaR of the move over exactly those
//!    prices inside the zkVM and makes a Groth16 proof.
//! 3. `approve` rebuilds the journal from this contract's own state (its
//!    price window, the amount, its limit), and asks the RISC Zero verifier
//!    whether the proof matches. Only then may the vault send that amount once.
//! 4. The vault's ordinary `invest(gate, amount)` calls `deposit` here, which
//!    spends the approval and passes the money on to the real destination.
//!
//! The vault is unchanged: the owner simply allowlists this gate instead of
//! the destination behind it.
#![no_std]

use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, token, vec,
    Address, Bytes, BytesN, Env, IntoVal, Map, Symbol, Vec,
};

/// How many recorded prices the VaR window holds (4 hours at Reflector's 5 minutes).
pub const MAX_POINTS: u32 = 48;
/// A window whose newest price is older than this cannot back an approval.
pub const MAX_AGE_SECS: u64 = 2 * 60 * 60;
/// Returns need this many more points than the lag, so the 5% tail means something.
pub const MIN_RETURNS: u32 = 20;
/// An approval must be used within this many ledgers (about an hour).
pub const APPROVAL_LEDGERS: u32 = 720;

// ------------------------------------------------------------ Reflector

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contractclient(name = "OracleClient")]
pub trait Oracle {
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
    fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData>;
    fn resolution(env: Env) -> u32;
}

// ------------------------------------------------------------ RISC Zero

#[contractclient(name = "VerifierClient")]
pub trait Verifier {
    /// Panics unless `seal` proves `image_id` ran and committed a journal with this sha256.
    fn verify(env: Env, seal: Bytes, image_id: BytesN<32>, journal: BytesN<32>);
}

// ------------------------------------------------------------ destination

#[contractclient(name = "TargetClient")]
pub trait Target {
    fn deposit(env: Env, from: Address, amount: i128);
    fn withdraw(env: Env, to: Address, amount: i128);
    fn balance(env: Env, of: Address) -> i128;
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Point {
    pub ts: u64,
    pub price: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Approval {
    pub amount: i128,
    pub var: i128,
    pub until: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub oracle: Address,
    pub asset: Asset,
    pub verifier: Address,
    pub image_id: BytesN<32>,
    pub target: Address,
    pub token: Address,
    pub limit_bps: u32,
    pub lag: u32,
}

#[contracttype]
enum Key {
    Config,
    Window,
    Head,
    Count,
    Approvals,
    /// A proof's journal digest, once it has made an approval: each proof works once.
    UsedProof(BytesN<32>),
    Units,
    TotalUnits,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NoPrices = 1,
    TooFewPrices = 2,
    StalePrices = 3,
    OverLimit = 4,
    NoApproval = 5,
    ApprovalExpired = 6,
    WrongAmount = 7,
    BadAmount = 8,
    Insufficient = 9,
    BadLimit = 10,
    /// That proof already made an approval.
    ProofUsed = 11,
}

fn cfg(env: &Env) -> Config {
    env.storage().instance().get(&Key::Config).unwrap()
}
fn window(env: &Env) -> Vec<Point> {
    env.storage().instance().get(&Key::Window).unwrap_or(Vec::new(env))
}
fn approvals(env: &Env) -> Map<Address, Approval> {
    env.storage().instance().get(&Key::Approvals).unwrap_or(Map::new(env))
}
fn units(env: &Env) -> Map<Address, i128> {
    env.storage().instance().get(&Key::Units).unwrap_or(Map::new(env))
}
fn total_units(env: &Env) -> i128 {
    env.storage().instance().get(&Key::TotalUnits).unwrap_or(0)
}
fn bump(env: &Env) {
    env.storage().instance().extend_ttl(100_000, 535_000);
}

/// sha256 over every (ts u64 BE, price i128 BE), oldest first. fisc-risk-core computes the same.
pub fn window_hash(env: &Env, w: &Vec<Point>) -> BytesN<32> {
    let mut b = Bytes::new(env);
    for p in w.iter() {
        b.extend_from_array(&p.ts.to_be_bytes());
        b.extend_from_array(&p.price.to_be_bytes());
    }
    env.crypto().sha256(&b).into()
}

/// The 72 bytes the guest commits: window hash, amount, limit, lag, VaR.
pub fn journal(env: &Env, window: &BytesN<32>, amount: i128, limit_bps: u32, lag: u32, var: i128) -> Bytes {
    let mut j = Bytes::from_array(env, &window.to_array());
    j.extend_from_array(&amount.to_be_bytes());
    j.extend_from_array(&limit_bps.to_be_bytes());
    j.extend_from_array(&lag.to_be_bytes());
    j.extend_from_array(&var.to_be_bytes());
    j
}

#[contract]
pub struct RiskGate;

#[contractimpl]
impl RiskGate {
    #[allow(clippy::too_many_arguments)]
    pub fn __constructor(
        env: Env,
        admin: Address,
        oracle: Address,
        asset: Asset,
        verifier: Address,
        image_id: BytesN<32>,
        target: Address,
        token: Address,
        limit_bps: u32,
        lag: u32,
    ) {
        if limit_bps == 0 || limit_bps > 10_000 || lag == 0 || lag + MIN_RETURNS > MAX_POINTS {
            panic_with_error!(&env, Error::BadLimit);
        }
        let c = Config { admin, oracle, asset, verifier, image_id, target, token, limit_bps, lag };
        env.storage().instance().set(&Key::Config, &c);
        env.storage().instance().set(&Key::Head, &BytesN::from_array(&env, &[0u8; 32]));
    }

    // ------------------------------------------------------------ prices

    /// Anyone may call: copies Reflector's prices since the last recorded one
    /// (at most `MAX_POINTS`, one per Reflector period) into the window.
    /// Returns how many new prices were recorded.
    pub fn record(env: Env) -> u32 {
        bump(&env);
        let c = cfg(&env);
        let oracle = OracleClient::new(&env, &c.oracle);
        let newest = oracle.lastprice(&c.asset).unwrap_or_else(|| panic_with_error!(&env, Error::NoPrices));
        let step = oracle.resolution() as u64;
        let mut w = window(&env);
        let last = w.last().map(|p| p.ts).unwrap_or(0);
        // Walk back from the newest price one period at a time; Reflector keeps a day of history.
        let mut fresh: Vec<Point> = Vec::new(&env);
        let mut ts = newest.timestamp;
        // At most MAX_POINTS periods are looked at. The window must be evenly spaced, one
        // period per point, because the proof's `lag` counts points as periods: so the walk
        // stops at the first period with no price, rather than skipping over it.
        for _ in 0..MAX_POINTS {
            if ts <= last {
                break;
            }
            match oracle.price(&c.asset, &ts) {
                Some(d) if d.price > 0 => fresh.push_front(Point { ts, price: d.price }),
                _ => break,
            }
            if ts < step || step == 0 {
                break;
            }
            ts -= step;
        }
        let mut head: BytesN<32> = env.storage().instance().get(&Key::Head).unwrap();
        let mut count: u64 = env.storage().instance().get(&Key::Count).unwrap_or(0);
        // A gap since the last recording: the old points cannot sit next to the new ones,
        // so the window starts again from the new run (the hash chain carries on).
        if let Some(first) = fresh.first() {
            if !w.is_empty() && first.ts != last + step {
                w = Vec::new(&env);
            }
        }
        let mut added = 0u32;
        let mut prev = last;
        for p in fresh.iter() {
            if p.ts <= prev {
                continue;
            }
            prev = p.ts;
            let mut b = Bytes::from_array(&env, &head.to_array());
            b.extend_from_array(&p.ts.to_be_bytes());
            b.extend_from_array(&p.price.to_be_bytes());
            head = env.crypto().sha256(&b).into();
            w.push_back(p.clone());
            count += 1;
            added += 1;
        }
        while w.len() > MAX_POINTS {
            w.pop_front();
        }
        env.storage().instance().set(&Key::Window, &w);
        env.storage().instance().set(&Key::Head, &head);
        env.storage().instance().set(&Key::Count, &count);
        if added > 0 {
            env.events().publish((symbol_short!("record"), added), (prev, head));
        }
        added
    }

    /// The recorded prices the next proof must use, oldest first.
    pub fn window(env: Env) -> Vec<Point> {
        window(&env)
    }
    pub fn window_hash(env: Env) -> BytesN<32> {
        window_hash(&env, &window(&env))
    }
    /// Hash chain over every price ever recorded, and how many there were.
    pub fn head(env: Env) -> (BytesN<32>, u64) {
        (env.storage().instance().get(&Key::Head).unwrap(), env.storage().instance().get(&Key::Count).unwrap_or(0))
    }
    pub fn config(env: Env) -> Config {
        cfg(&env)
    }

    // ------------------------------------------------------------ proof

    /// Anyone may submit a proof; the proof is the authority. Approves `vault`
    /// to send exactly `amount` once, within about an hour.
    pub fn approve(env: Env, vault: Address, amount: i128, var: i128, seal: Bytes) {
        bump(&env);
        let c = cfg(&env);
        if amount <= 0 || var < 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        let w = window(&env);
        if w.len() < c.lag + MIN_RETURNS {
            panic_with_error!(&env, Error::TooFewPrices);
        }
        // Too old, or dated after this ledger: neither describes the market now.
        let newest = w.last().unwrap().ts;
        if env.ledger().timestamp() > newest + MAX_AGE_SECS || newest > env.ledger().timestamp() {
            panic_with_error!(&env, Error::StalePrices);
        }
        // Belt and braces: the guest already refuses, but never record an approval over the limit.
        if var * 10_000 > amount * c.limit_bps as i128 {
            panic_with_error!(&env, Error::OverLimit);
        }
        let wh = window_hash(&env, &w);
        let j = journal(&env, &wh, amount, c.limit_bps, c.lag, var);
        let digest: BytesN<32> = env.crypto().sha256(&j).into();
        let used = Key::UsedProof(digest.clone());
        if env.storage().persistent().has(&used) {
            panic_with_error!(&env, Error::ProofUsed);
        }
        VerifierClient::new(&env, &c.verifier).verify(&seal, &c.image_id, &digest);
        env.storage().persistent().set(&used, &true);
        env.storage().persistent().extend_ttl(&used, 100_000, 535_000);
        let a = Approval { amount, var, until: env.ledger().sequence() + APPROVAL_LEDGERS };
        let mut all = approvals(&env);
        all.set(vault.clone(), a);
        env.storage().instance().set(&Key::Approvals, &all);
        env.events().publish((symbol_short!("approve"), vault), (amount, var, c.limit_bps, wh));
    }

    pub fn approval(env: Env, vault: Address) -> Option<Approval> {
        approvals(&env).get(vault)
    }

    /// The owner may tighten or loosen the limit; proofs made for the old limit stop matching.
    pub fn set_limit(env: Env, limit_bps: u32) {
        let mut c = cfg(&env);
        c.admin.require_auth();
        if limit_bps == 0 || limit_bps > 10_000 {
            panic_with_error!(&env, Error::BadLimit);
        }
        c.limit_bps = limit_bps;
        env.storage().instance().set(&Key::Config, &c);
        env.events().publish((symbol_short!("limit"),), limit_bps);
    }

    // ------------------------------------------------------------ destination

    /// Called by the vault's `invest`: spends the approval, then passes the money on.
    pub fn deposit(env: Env, from: Address, amount: i128) {
        from.require_auth();
        bump(&env);
        let c = cfg(&env);
        let mut all = approvals(&env);
        let a = all.get(from.clone()).unwrap_or_else(|| panic_with_error!(&env, Error::NoApproval));
        if env.ledger().sequence() > a.until {
            panic_with_error!(&env, Error::ApprovalExpired);
        }
        if amount != a.amount {
            panic_with_error!(&env, Error::WrongAmount);
        }
        all.remove(from.clone());
        env.storage().instance().set(&Key::Approvals, &all);

        let me = env.current_contract_address();
        token::Client::new(&env, &c.token).transfer(&from, &me, &amount);
        let target = TargetClient::new(&env, &c.target);
        let before = target.balance(&me);
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: c.token.clone(),
                    fn_name: Symbol::new(&env, "transfer"),
                    args: (me.clone(), c.target.clone(), amount).into_val(&env),
                },
                sub_invocations: Vec::new(&env),
            }),
        ]);
        target.deposit(&me, &amount);
        let total = total_units(&env);
        let minted = if total == 0 || before == 0 { amount } else { amount * total / before };
        let mut u = units(&env);
        u.set(from.clone(), u.get(from.clone()).unwrap_or(0) + minted);
        env.storage().instance().set(&Key::Units, &u);
        env.storage().instance().set(&Key::TotalUnits, &(total + minted));
        env.events().publish((symbol_short!("invest"), from), (amount, a.var));
    }

    /// Money always comes back without a proof: risk limits only stop money going out.
    pub fn withdraw(env: Env, to: Address, amount: i128) {
        to.require_auth();
        bump(&env);
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        let c = cfg(&env);
        let me = env.current_contract_address();
        let target = TargetClient::new(&env, &c.target);
        let held = target.balance(&me);
        let total = total_units(&env);
        let mut u = units(&env);
        let mine = u.get(to.clone()).unwrap_or(0);
        if total == 0 || amount > mine * held / total {
            panic_with_error!(&env, Error::Insufficient);
        }
        // Burn units rounded up, so nobody leaves with more than their share.
        let burn = ((amount * total + held - 1) / held).min(mine);
        u.set(to.clone(), mine - burn);
        env.storage().instance().set(&Key::Units, &u);
        env.storage().instance().set(&Key::TotalUnits, &(total - burn));
        target.withdraw(&me, &amount);
        token::Client::new(&env, &c.token).transfer(&me, &to, &amount);
        env.events().publish((symbol_short!("recall"), to), amount);
    }

    pub fn balance(env: Env, of: Address) -> i128 {
        let total = total_units(&env);
        if total == 0 {
            return 0;
        }
        let held = TargetClient::new(&env, &cfg(&env).target).balance(&env.current_contract_address());
        units(&env).get(of).unwrap_or(0) * held / total
    }
}

#[cfg(test)]
mod test;

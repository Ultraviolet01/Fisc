extern crate std;
use super::*;
use fisc_vault::{Fisc, FiscClient, Policy};
use soroban_sdk::testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke};
use soroban_sdk::token::{StellarAssetClient, TokenClient};

// Reflector stand-in: lastprice, price at a timestamp, and a 5-minute resolution.
#[contracttype]
enum OKey { Last, At(u64) }
#[contract]
struct MockOracle;
#[contractimpl]
impl MockOracle {
    pub fn set(env: Env, newest_first: Vec<PriceData>) {
        for p in newest_first.iter() {
            env.storage().temporary().set(&OKey::At(p.timestamp), &p);
        }
        env.storage().instance().set(&OKey::Last, &newest_first.first().unwrap());
    }
    pub fn lastprice(env: Env, _asset: Asset) -> Option<PriceData> {
        env.storage().instance().get(&OKey::Last)
    }
    pub fn price(env: Env, _asset: Asset, timestamp: u64) -> Option<PriceData> {
        env.storage().temporary().get(&OKey::At(timestamp))
    }
    pub fn resolution(_env: Env) -> u32 {
        STEP as u32
    }
}

// Verifier stand-in: a "proof" is valid only if the seal is the journal digest itself,
// so the test still checks that the gate rebuilt exactly the right journal.
#[contract]
struct MockVerifier;
#[contractimpl]
impl MockVerifier {
    pub fn verify(env: Env, seal: Bytes, _image_id: BytesN<32>, journal: BytesN<32>) {
        if seal != Bytes::from_array(&env, &journal.to_array()) {
            panic!("verification failed");
        }
    }
}

// Destination stand-in that holds money and can pay interest.
#[contracttype]
enum TKey { Token, Bal(Address) }
#[contract]
struct MockTarget;
#[contractimpl]
impl MockTarget {
    pub fn __constructor(env: Env, token: Address) {
        env.storage().instance().set(&TKey::Token, &token);
    }
    pub fn deposit(env: Env, from: Address, amount: i128) {
        from.require_auth();
        let t: Address = env.storage().instance().get(&TKey::Token).unwrap();
        token::Client::new(&env, &t).transfer(&from, &env.current_contract_address(), &amount);
        let b = Self::balance(env.clone(), from.clone());
        env.storage().instance().set(&TKey::Bal(from), &(b + amount));
    }
    pub fn withdraw(env: Env, to: Address, amount: i128) {
        to.require_auth();
        let b = Self::balance(env.clone(), to.clone());
        assert!(amount <= b);
        env.storage().instance().set(&TKey::Bal(to.clone()), &(b - amount));
        let t: Address = env.storage().instance().get(&TKey::Token).unwrap();
        token::Client::new(&env, &t).transfer(&env.current_contract_address(), &to, &amount);
    }
    pub fn balance(env: Env, of: Address) -> i128 {
        env.storage().instance().get(&TKey::Bal(of)).unwrap_or(0)
    }
    pub fn add_interest(env: Env, of: Address, amount: i128) {
        let b = Self::balance(env.clone(), of.clone());
        env.storage().instance().set(&TKey::Bal(of), &(b + amount));
    }
}

const T0: u64 = 1_800_000_000;
const STEP: u64 = 300;
const LAG: u32 = 12;
const LIMIT: u32 = 100; // 1%

struct S<'a> {
    env: Env,
    gate: RiskGateClient<'a>,
    oracle: MockOracleClient<'a>,
    target: MockTargetClient<'a>,
    vault: FiscClient<'a>,
    usdc: TokenClient<'a>,
    mint: StellarAssetClient<'a>,
}

fn setup() -> S<'static> {
    let env = Env::default();
    // The first record() makes 48 calls to the oracle; the test host's native mock contracts
    // are metered well above real wasm, so lift the cap here (on testnet it fits: see README).
    env.cost_estimate().budget().reset_unlimited();
    env.mock_all_auths_allowing_non_root_auth();
    env.ledger().set_timestamp(T0);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let oracle = env.register(MockOracle, ());
    let verifier = env.register(MockVerifier, ());
    let target = env.register(MockTarget, (sac.address(),));
    let asset = Asset::Other(Symbol::new(&env, "USDC"));
    let gate = env.register(
        RiskGate,
        (Address::generate(&env), oracle.clone(), asset, verifier, BytesN::from_array(&env, &[9u8; 32]), target.clone(), sac.address(), LIMIT, LAG),
    );
    let policy = Policy { per_payment_cap: 1_000, daily_cap: 1_500, cash_buffer: 2_000 };
    let vid = env.register(Fisc, (Address::generate(&env), Address::generate(&env), T0 + 90 * 86_400, Option::<Address>::None, sac.address(), policy));
    let mint = StellarAssetClient::new(&env, &sac.address());
    mint.mint(&vid, &10_000_0000000);
    let vault = FiscClient::new(&env, &vid);
    vault.set_target(&gate, &true);
    fisc_vault::testutils::gate(&env, &vault);
    S {
        gate: RiskGateClient::new(&env, &gate),
        oracle: MockOracleClient::new(&env, &oracle),
        target: MockTargetClient::new(&env, &target),
        usdc: TokenClient::new(&env, &sac.address()),
        vault,
        mint,
        env,
    }
}

/// `n` prices ending now, newest first, from a price function of the index (0 = oldest).
fn feed(s: &S, n: u64, end: u64, f: impl Fn(u64) -> i128) {
    let mut v = Vec::new(&s.env);
    for i in (0..n).rev() {
        v.push_back(PriceData { price: f(i), timestamp: end - (n - 1 - i) * STEP });
    }
    s.oracle.set(&v);
}

const ONE: i128 = 100_000_000_000_000; // 1.0 at Reflector's 14 decimals

/// What fisc-prove computes: the same historical-simulation VaR (kept in sync with prover/core).
fn var_of(w: &Vec<Point>, amount: i128) -> i128 {
    let mut pnl: std::vec::Vec<i128> = std::vec::Vec::new();
    for i in LAG..w.len() {
        let (a, b) = (w.get(i - LAG).unwrap().price, w.get(i).unwrap().price);
        pnl.push(((b - a) * amount).div_euclid(a));
    }
    pnl.sort();
    (-pnl[pnl.len() * 5 / 100]).max(0)
}

/// A "proof" the mock verifier accepts: the digest of the journal the guest would commit.
fn proof(s: &S, amount: i128, var: i128) -> Bytes {
    let j = journal(&s.env, &s.gate.window_hash(), amount, LIMIT, LAG, var);
    let d: BytesN<32> = s.env.crypto().sha256(&j).into();
    Bytes::from_array(&s.env, &d.to_array())
}

fn err<T, E>(r: Result<T, Result<soroban_sdk::Error, E>>) -> Error {
    match r {
        Err(Ok(e)) => Error::try_from(e).expect("not a gate error"),
        _ => panic!("expected a contract error"),
    }
}

#[test]
fn record_keeps_reflector_history_in_order_and_chains_it() {
    let s = setup();
    feed(&s, 40, T0, |i| ONE + i as i128);
    assert_eq!(s.gate.record(), 40);
    let w = s.gate.window();
    assert_eq!(w.len(), 40);
    assert!(w.get(0).unwrap().ts < w.get(39).unwrap().ts);
    assert_eq!(s.gate.record(), 0); // nothing new
    let (h1, n1) = s.gate.head();
    assert_eq!(n1, 40);
    // 20 more points: the window keeps only the newest 48, the chain keeps counting.
    s.env.ledger().set_timestamp(T0 + 20 * STEP);
    feed(&s, 48, T0 + 20 * STEP, |i| ONE + 100 + i as i128);
    assert_eq!(s.gate.record(), 20);
    assert_eq!(s.gate.window().len(), MAX_POINTS);
    let (h2, n2) = s.gate.head();
    assert_eq!(n2, 60);
    assert_ne!(h1, h2);
}

#[test]
fn a_proven_move_goes_through_the_vault_once() {
    let s = setup();
    feed(&s, 48, T0, |i| ONE + (i as i128 % 3) * 10_000_000_000); // ±0.0002 wiggle
    s.gate.record();
    let amount = 5_000_0000000;
    let var = var_of(&s.gate.window(), amount);
    assert!(var * 10_000 <= amount * LIMIT as i128);
    let gate_seal = proof(&s, amount, var);
    s.gate.approve(&s.vault.address, &amount, &var, &gate_seal);
    { let id = s.vault.propose_invest(&s.gate.address, &amount, &0, &fisc_vault::testutils::proof(&s.env, &s.vault, amount, 0)); s.vault.approve_invest(&id); }
    assert_eq!(s.usdc.balance(&s.target.address), amount);
    assert_eq!(s.gate.balance(&s.vault.address), amount);
    // The proof is spent: the same move again is refused.
    assert!(s.vault.try_propose_invest(&s.gate.address, &amount, &0, &fisc_vault::testutils::proof(&s.env, &s.vault, amount, 0)).is_err());
    assert_eq!(s.gate.approval(&s.vault.address), None);
    // Replaying the same proof cannot make a second approval while the window is unchanged.
    assert_eq!(err(s.gate.try_approve(&s.vault.address, &amount, &var, &gate_seal)), Error::ProofUsed);
}

#[test]
fn a_move_without_a_proof_is_refused() {
    let s = setup();
    refused_at_approval(&s, &s.gate.address, &1_000_0000000, &0, &fisc_vault::testutils::proof(&s.env, &s.vault, 1_000_0000000, 0));
    assert_eq!(err(s.gate.try_deposit(&s.vault.address, &1)), Error::NoApproval);
}

#[test]
fn a_forged_or_mismatched_proof_is_refused() {
    let s = setup();
    feed(&s, 48, T0, |i| ONE + (i as i128 % 5) * 10_000_000_000);
    s.gate.record();
    let amount = 5_000_0000000;
    let var = var_of(&s.gate.window(), amount);
    assert!(var > 0);
    // Garbage seal.
    assert!(s.gate.try_approve(&s.vault.address, &amount, &var, &Bytes::from_array(&s.env, &[1u8; 32])).is_err());
    // A real proof for one amount cannot approve a bigger one.
    let p = proof(&s, amount, var);
    assert!(s.gate.try_approve(&s.vault.address, &(amount * 2), &var, &p).is_err());
    // Nor claim a smaller risk than was proven.
    assert!(s.gate.try_approve(&s.vault.address, &amount, &(var - 1), &p).is_err());
    // A proof made over old prices stops matching once new prices are recorded.
    s.env.ledger().set_timestamp(T0 + STEP);
    feed(&s, 48, T0 + STEP, |i| ONE + (i as i128 % 5) * 10_000_000_000);
    s.gate.record();
    assert!(s.gate.try_approve(&s.vault.address, &amount, &var, &p).is_err());
}

#[test]
fn risk_over_the_limit_is_refused_and_the_amount_must_match() {
    let s = setup();
    // A price falling 0.5% every interval: the hourly VaR is far above a 1% limit.
    feed(&s, 48, T0, |i| ONE * (400 - i as i128) / 400);
    s.gate.record();
    let amount = 1_000_0000000;
    let var = var_of(&s.gate.window(), amount);
    assert!(var * 10_000 > amount * LIMIT as i128);
    assert_eq!(err(s.gate.try_approve(&s.vault.address, &amount, &var, &proof(&s, amount, var))), Error::OverLimit);
    // With a looser limit the same move is fine, but only for the exact amount proven.
    s.gate.set_limit(&2_000);
    let j = journal(&s.env, &s.gate.window_hash(), amount, 2_000, LAG, var);
    let d: BytesN<32> = s.env.crypto().sha256(&j).into();
    s.gate.approve(&s.vault.address, &amount, &var, &Bytes::from_array(&s.env, &d.to_array()));
    refused_at_approval(&s, &s.gate.address, &(amount - 1), &0, &fisc_vault::testutils::proof(&s.env, &s.vault, amount - 1, 0));
    { let id = s.vault.propose_invest(&s.gate.address, &amount, &0, &fisc_vault::testutils::proof(&s.env, &s.vault, amount, 0)); s.vault.approve_invest(&id); }
}

#[test]
fn stale_or_short_history_cannot_back_an_approval() {
    let s = setup();
    feed(&s, 20, T0, |_| ONE);
    s.gate.record();
    assert_eq!(err(s.gate.try_approve(&s.vault.address, &1, &0, &Bytes::new(&s.env))), Error::TooFewPrices);
    let end = T0 + 28 * STEP;
    s.env.ledger().set_timestamp(end);
    feed(&s, 48, end, |_| ONE);
    assert_eq!(s.gate.record(), 28);
    s.env.ledger().set_timestamp(end + MAX_AGE_SECS + 1);
    assert_eq!(err(s.gate.try_approve(&s.vault.address, &1, &0, &Bytes::new(&s.env))), Error::StalePrices);
    // Dated after the ledger: refused too, though not "old".
    s.env.ledger().set_timestamp(end - 1);
    assert_eq!(err(s.gate.try_approve(&s.vault.address, &1, &0, &Bytes::new(&s.env))), Error::StalePrices);
}

#[test]
fn an_approval_expires() {
    let s = setup();
    feed(&s, 48, T0, |_| ONE);
    s.gate.record();
    s.gate.approve(&s.vault.address, &1_000, &0, &proof(&s, 1_000, 0));
    s.env.ledger().with_mut(|l| l.sequence_number += APPROVAL_LEDGERS + 1);
    refused_at_approval(&s, &s.gate.address, &1_000, &0, &fisc_vault::testutils::proof(&s.env, &s.vault, 1_000, 0));
}

#[test]
fn money_comes_back_without_a_proof_with_interest() {
    let s = setup();
    feed(&s, 48, T0, |_| ONE);
    s.gate.record();
    s.gate.approve(&s.vault.address, &4_000_0000000, &0, &proof(&s, 4_000_0000000, 0));
    { let id = s.vault.propose_invest(&s.gate.address, &4_000_0000000, &0, &fisc_vault::testutils::proof(&s.env, &s.vault, 4_000_0000000, 0)); s.vault.approve_invest(&id); }
    s.target.add_interest(&s.gate.address, &40_0000000);
    s.mint.mint(&s.target.address, &40_0000000);
    assert_eq!(s.gate.balance(&s.vault.address), 4_040_0000000);
    s.vault.recall(&s.vault.owner(), &s.gate.address, &4_040_0000000);
    assert_eq!(s.usdc.balance(&s.vault.address), 10_040_0000000);
    assert_eq!(s.gate.balance(&s.vault.address), 0);
}

#[test]
fn invest_and_recall_work_with_real_contract_authorisation() {
    // Only the agent's signature is mocked: vault -> gate -> target -> token must really authorise.
    let s = setup();
    feed(&s, 48, T0, |_| ONE);
    s.gate.record();
    let amount: i128 = 3_000_0000000;
    s.gate.approve(&s.vault.address, &amount, &0, &proof(&s, amount, 0));
    let agent = s.vault.agent();
    let seal = fisc_vault::testutils::proof(&s.env, &s.vault, amount, 0);
    s.env.set_auths(&[]);
    let id = s.vault
        .mock_auths(&[MockAuth {
            address: &agent,
            invoke: &MockAuthInvoke { contract: &s.vault.address, fn_name: "propose_invest", args: (s.gate.address.clone(), amount, 0i128, seal.clone()).into_val(&s.env), sub_invokes: &[] },
        }])
        .propose_invest(&s.gate.address, &amount, &0, &seal);
    // Nothing moves until the owner approves; that call's authorisation is real too.
    let owner = s.vault.owner();
    s.vault
        .mock_auths(&[MockAuth {
            address: &owner,
            invoke: &MockAuthInvoke { contract: &s.vault.address, fn_name: "approve_invest", args: (id,).into_val(&s.env), sub_invokes: &[] },
        }])
        .approve_invest(&id);
    assert_eq!(s.usdc.balance(&s.target.address), amount);
    s.vault
        .mock_auths(&[MockAuth {
            address: &agent,
            invoke: &MockAuthInvoke { contract: &s.vault.address, fn_name: "recall", args: (agent.clone(), s.gate.address.clone(), 1_000_0000000i128).into_val(&s.env), sub_invokes: &[] },
        }])
        .recall(&agent, &s.gate.address, &1_000_0000000);
    assert_eq!(s.usdc.balance(&s.vault.address), 8_000_0000000);
}

#[test]
fn the_window_hash_matches_the_prover() {
    // Same two points hashed by prover/core's window_hash (sha256 of ts u64 BE || price i128 BE).
    let env = Env::default();
    let mut w = Vec::new(&env);
    w.push_back(Point { ts: 1, price: 2 });
    let mut raw = [0u8; 24];
    raw[7] = 1;
    raw[23] = 2;
    let want: BytesN<32> = env.crypto().sha256(&Bytes::from_array(&env, &raw)).into();
    assert_eq!(window_hash(&env, &w), want);
}

/// The agent may propose; the gate refuses the money when the owners approve.
fn refused_at_approval(s: &S, target: &Address, amount: &i128, var: &i128, seal: &Bytes) {
    let id = s.vault.propose_invest(target, amount, var, seal);
    assert!(s.vault.try_approve_invest(&id).is_err());
    s.vault.reject_invest(&s.vault.owner(), &id);
}

/// Every point one oracle period after the one before it.
fn evenly_spaced(w: &Vec<Point>) -> bool {
    (1..w.len()).all(|i| w.get(i).unwrap().ts == w.get(i - 1).unwrap().ts + STEP)
}

#[test]
fn a_missing_price_never_leaves_an_uneven_window() {
    let s = setup();
    let end = s.env.ledger().timestamp();
    // 40 periods, but Reflector has no price 10 periods back.
    let mut v = Vec::new(&s.env);
    for i in 0..40u64 {
        if i != 10 {
            v.push_back(PriceData { price: 1_000_000 + i as i128, timestamp: end - i * STEP });
        }
    }
    s.oracle.set(&v);
    // Only the unbroken run up to now is kept: 10 points, all one period apart.
    assert_eq!(s.gate.record(), 10);
    let w = s.gate.window();
    assert_eq!(w.len(), 10);
    assert!(evenly_spaced(&w));
    assert_eq!(w.last().unwrap().ts, end);
}

#[test]
fn a_gap_between_recordings_starts_the_window_again() {
    let s = setup();
    let t0 = s.env.ledger().timestamp();
    feed(&s, 30, t0, |i| 1_000_000 + i as i128);
    assert_eq!(s.gate.record(), 30);
    let (_, count) = s.gate.head();
    // Two periods later, with the period in between missing at Reflector.
    let t1 = t0 + 2 * STEP;
    s.env.ledger().set_timestamp(t1);
    let mut v = Vec::new(&s.env);
    v.push_back(PriceData { price: 2_000_000, timestamp: t1 });
    s.oracle.set(&v);
    assert_eq!(s.gate.record(), 1);
    let w = s.gate.window();
    assert_eq!(w.len(), 1); // the old 30 cannot sit next to it
    assert_eq!(w.get(0).unwrap().ts, t1);
    assert_eq!(s.gate.head().1, count + 1); // the hash chain carries on
    // The next period follows on: the window grows again, still evenly spaced.
    let t2 = t1 + STEP;
    s.env.ledger().set_timestamp(t2);
    let mut v = Vec::new(&s.env);
    v.push_back(PriceData { price: 2_000_100, timestamp: t2 });
    s.oracle.set(&v);
    assert_eq!(s.gate.record(), 1);
    assert_eq!(s.gate.window().len(), 2);
    assert!(evenly_spaced(&s.gate.window()));
}

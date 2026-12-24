//! What happens to a Fisc vault when Blend goes wrong.
//!
//! The first part runs against Blend's real contracts (`testdata/blend`): the pool code is
//! byte for byte the one Fisc lends to on testnet. The last part uses pools that misbehave in
//! ways the real one should not, to check the vault does not rely on Blend being honest.
//!
//! The rule in every case: a failed move changes nothing, listed bills are still paid from the
//! cash in the vault, and money that can come home does.
extern crate std;
use super::*;
use fisc_vault::{Fisc, FiscClient, PayeeStatus, Policy, ProposalStatus};
use soroban_sdk::testutils::{Address as _, BytesN as _, Ledger};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{BytesN, String};

mod comet { soroban_sdk::contractimport!(file = "testdata/blend/comet.wasm"); }
mod emitter { soroban_sdk::contractimport!(file = "testdata/blend/emitter.wasm"); }
mod backstop { soroban_sdk::contractimport!(file = "testdata/blend/backstop.wasm"); }
mod factory { soroban_sdk::contractimport!(file = "testdata/blend/pool_factory.wasm"); }
mod blend { soroban_sdk::contractimport!(file = "testdata/blend/pool.wasm"); }

const T0: u64 = 1_800_000_000;
const DAY: u64 = 86_400;
const USDC: i128 = 10_000_000;

// ------------------------------------------------------------- the oracle

#[contracttype]
#[derive(Clone)]
pub enum Asset { Stellar(Address), Other(Symbol) }
#[contracttype]
#[derive(Clone)]
pub struct PriceData { pub price: i128, pub timestamp: u64 }
#[contracttype]
#[derive(Clone, Copy, PartialEq)]
pub enum Feed { Good, NoPrice, Stale, Down }

/// The price feed Blend reads, which can lose its price, go stale or stop answering.
#[contract]
struct Oracle;
#[contractimpl]
impl Oracle {
    pub fn set(env: Env, feed: Feed) { env.storage().instance().set(&symbol_short!("feed"), &feed); }
    pub fn decimals(_env: Env) -> u32 { 7 }
    pub fn lastprice(env: Env, _asset: Asset) -> Option<PriceData> {
        let now = env.ledger().timestamp();
        match env.storage().instance().get(&symbol_short!("feed")).unwrap_or(Feed::Good) {
            Feed::Good => Some(PriceData { price: USDC, timestamp: now }),
            Feed::NoPrice => None,
            Feed::Stale => Some(PriceData { price: USDC, timestamp: now - 2 * DAY }),
            Feed::Down => panic!("oracle down"),
        }
    }
}

// ------------------------------------------------------------ the real pool

struct Real<'a> {
    env: Env,
    vault: FiscClient<'a>,
    adapter: BlendAdapterClient<'a>,
    pool: blend::Client<'a>,
    oracle: OracleClient<'a>,
    usdc: TokenClient<'a>,
    coll: Address,
    vendor: Address,
    whale: Address,
}

fn reserve_config() -> blend::ReserveConfig {
    blend::ReserveConfig {
        index: 0, decimals: 7, c_factor: 0_7500000, l_factor: 0_9000000, util: 0_7500000, max_util: 0_9500000,
        r_base: 0_0100000, r_one: 0_0500000, r_two: 0_5000000, r_three: 1_5000000, reactivity: 20,
        supply_cap: 100_000_000 * USDC, enabled: true,
    }
}

/// Blend deployed from its own code, a vault with 10,000 USDC and an approved vendor, and
/// `lent` of it in the pool. The buffer is 2,000.
fn real(lent: i128) -> Real<'static> {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    env.cost_estimate().budget().reset_unlimited();
    env.ledger().set_timestamp(T0);
    let admin = Address::generate(&env);
    let new_token = || env.register_stellar_asset_contract_v2(admin.clone()).address();
    let (blnd, usdc, coll) = (new_token(), new_token(), new_token());
    let mint = |t: &Address, to: &Address, a: i128| StellarAssetClient::new(&env, t).mint(to, &a);

    // Blend's own deployment, as in blend-contract-sdk's fixture.
    mint(&blnd, &admin, 2_001_000 * USDC);
    mint(&usdc, &admin, 50_025 * USDC);
    let comet = comet::Client::new(&env, &env.register(comet::WASM, ()));
    comet.init(&admin, &vec![&env, blnd.clone(), usdc.clone()], &vec![&env, 0_8000000, 0_2000000], &vec![&env, 1_000 * USDC, 25 * USDC], &0_0030000);
    comet.join_pool(&(199_900 * USDC), &vec![&env, 2_000_000 * USDC, 50_000 * USDC], &admin);
    let emitter = env.register(emitter::WASM, ());
    StellarAssetClient::new(&env, &blnd).set_admin(&emitter);
    let (backstop, factory) = (Address::generate(&env), Address::generate(&env));
    emitter::Client::new(&env, &emitter).initialize(&blnd, &backstop, &comet.address);
    env.register_at(&backstop, backstop::WASM, (comet.address.clone(), emitter, blnd.clone(), usdc.clone(), factory.clone(), Vec::<(Address, i128)>::new(&env)));
    let pool_hash = env.deployer().upload_contract_wasm(blend::WASM);
    env.register_at(&factory, factory::WASM, (factory::PoolInitMeta { backstop: backstop.clone(), blnd_id: blnd, pool_hash },));

    let oracle = OracleClient::new(&env, &env.register(Oracle, ()));
    let pool_id = factory::Client::new(&env, &factory).deploy(&admin, &String::from_str(&env, "fisc"), &BytesN::<32>::random(&env), &oracle.address, &0_1000000, &4, &USDC);
    let pool = blend::Client::new(&env, &pool_id);
    for t in [&usdc, &coll] {
        pool.queue_set_reserve(t, &reserve_config());
        pool.set_reserve(t);
    }
    backstop::Client::new(&env, &backstop).deposit(&admin, &pool_id, &(50_000 * USDC));
    pool.set_status(&3);
    assert_eq!(pool.update_status(), 1, "the pool is active");

    let adapter = BlendAdapterClient::new(&env, &env.register(BlendAdapter, (pool_id, usdc.clone())));
    let policy = Policy { per_payment_cap: 1_000 * USDC, daily_cap: 1_500 * USDC, cash_buffer: 2_000 * USDC };
    let vid = env.register(Fisc, (Address::generate(&env), Address::generate(&env), T0 + 90 * DAY, Option::<Address>::None, usdc.clone(), policy));
    let vault = FiscClient::new(&env, &vid);
    mint(&usdc, &vid, 10_000 * USDC);
    let (vendor, whale) = (Address::generate(&env), Address::generate(&env));
    mint(&coll, &whale, 1_000_000 * USDC);
    vault.set_payee(&vendor, &PayeeStatus::Approved);
    vault.set_target(&adapter.address, &true);
    let r = Real { vault, adapter, pool, oracle, usdc: TokenClient::new(&env, &usdc), coll, vendor, whale, env };
    if lent > 0 {
        let id = propose(&r, lent);
        r.vault.approve_invest(&id);
    }
    r
}

/// Fresh prices, a valid proof, and the agent's proposal to lend `amount`.
fn propose(r: &Real, amount: i128) -> u32 {
    fisc_vault::testutils::gate(&r.env, &r.vault);
    r.vault.propose_invest(&r.adapter.address, &amount, &0, &fisc_vault::testutils::proof(&r.env, &r.vault, amount, 0))
}
fn ask(r: &Real, kind: u32, asset: &Address, amount: i128) -> blend::Request {
    let _ = r;
    blend::Request { request_type: kind, address: asset.clone(), amount }
}
const SUPPLY_COLLATERAL: u32 = 2;
const BORROW: u32 = 4;
const REPAY: u32 = 5;

/// Someone else posts collateral and borrows USDC, leaving the pool that much shorter of cash.
fn borrow(r: &Real, amount: i128) {
    r.pool.submit(&r.whale, &r.whale, &r.whale, &vec![&r.env, ask(r, SUPPLY_COLLATERAL, &r.coll, 100_000 * USDC), ask(r, BORROW, &r.usdc.address, amount)]);
}
/// Everything that must not move when a call fails.
fn state(r: &Real) -> (i128, i128, i128, i128) {
    (r.vault.balance(), r.adapter.shares(&r.vault.address), r.usdc.balance(&r.pool.address), r.usdc.balance(&r.adapter.address))
}
/// The agent can still pay a due bill from the vault's own cash.
fn bills_still_paid(r: &Real) {
    let (cash, had) = (r.vault.balance(), r.usdc.balance(&r.vendor));
    let bill = r.vault.add_bill(&r.vendor, &(100 * USDC), &0, &r.env.ledger().timestamp(), &String::from_str(&r.env, "Hosting"));
    r.vault.pay(&bill);
    assert_eq!(r.usdc.balance(&r.vendor), had + 100 * USDC);
    assert_eq!(r.vault.balance(), cash - 100 * USDC);
}

#[test]
fn real_blend_lends_earns_and_returns_principal_and_interest() {
    let r = real(7_000 * USDC);
    assert_eq!(state(&r).2, 7_000 * USDC, "the money is in Blend");
    borrow(&r, 5_000 * USDC);
    r.env.ledger().set_timestamp(T0 + 30 * DAY);
    let worth = r.adapter.balance(&r.vault.address);
    // The borrower pays it all back; repaying more than is owed returns the change.
    StellarAssetClient::new(&r.env, &r.usdc.address).mint(&r.whale, &(1_000 * USDC));
    r.pool.submit(&r.whale, &r.whale, &r.whale, &vec![&r.env, ask(&r, REPAY, &r.usdc.address, 6_000 * USDC)]);
    let worth = worth.max(r.adapter.balance(&r.vault.address));
    assert!(worth > 7_000 * USDC, "interest was earned: {worth}");
    r.vault.recall(&r.vault.owner(), &r.adapter.address, &worth);
    assert_eq!(r.vault.balance(), 3_000 * USDC + worth);
}

#[test]
fn real_blend_low_liquidity_recall_fails_whole_then_works_for_what_is_there() {
    let r = real(7_000 * USDC);
    borrow(&r, 6_600 * USDC); // 94% out on loan: 400 left in the pool
    let before = state(&r);
    assert_eq!(before.2, 400 * USDC);
    // More than the pool has: refused as a whole, no half-withdrawal, no shares burned.
    assert!(r.vault.try_recall(&r.vault.agent(), &r.adapter.address, &(5_000 * USDC)).is_err());
    assert_eq!(state(&r), before);
    bills_still_paid(&r);
    // What the pool can pay comes home now...
    let cash = r.vault.balance();
    r.vault.recall(&r.vault.agent(), &r.adapter.address, &(300 * USDC));
    assert_eq!(r.vault.balance(), cash + 300 * USDC);
    // ...and the rest once the loan is repaid.
    r.pool.submit(&r.whale, &r.whale, &r.whale, &vec![&r.env, ask(&r, REPAY, &r.usdc.address, 6_600 * USDC)]);
    let rest = r.adapter.balance(&r.vault.address);
    assert!(rest >= 6_700 * USDC - 10, "nothing was lost while it waited: {rest}");
    r.vault.recall(&r.vault.agent(), &r.adapter.address, &rest);
    assert_eq!(r.vault.balance(), cash + 300 * USDC + rest);
}

#[test]
fn real_blend_oracle_failure_never_traps_the_vaults_money() {
    for feed in [Feed::NoPrice, Feed::Stale, Feed::Down] {
        let r = real(6_000 * USDC);
        r.oracle.set(&feed);
        // The feed really is broken: Blend refuses to lend against it.
        let borrowed = r.pool.try_submit(&r.whale, &r.whale, &r.whale, &vec![&r.env, ask(&r, SUPPLY_COLLATERAL, &r.coll, 1_000 * USDC), ask(&r, BORROW, &r.usdc.address, 100 * USDC)]);
        assert!(borrowed.is_err(), "Blend lent against a broken price feed");
        // Fisc only supplies and never borrows, so its withdrawal needs no price.
        bills_still_paid(&r);
        let cash = r.vault.balance();
        let all = r.adapter.balance(&r.vault.address);
        r.vault.recall(&r.vault.agent(), &r.adapter.address, &all);
        assert_eq!(r.vault.balance(), cash + all);
        assert_eq!(r.adapter.shares(&r.vault.address), 0);
    }
}

/// The owners approve a loan Blend now refuses: nothing moves and the proposal stays open.
fn refused_whole(r: &Real, id: u32) {
    let before = state(r);
    assert!(r.vault.try_approve_invest(&id).is_err(), "Blend took money it should refuse");
    assert_eq!(state(r), before);
    assert_eq!(r.vault.invest_proposal(&id).unwrap().status, ProposalStatus::Open);
    bills_still_paid(r);
}
fn all_comes_home(r: &Real) {
    let (cash, all) = (r.vault.balance(), r.adapter.balance(&r.vault.address));
    assert!(all > 0);
    r.vault.recall(&r.vault.agent(), &r.adapter.address, &all);
    assert_eq!(r.vault.balance(), cash + all);
}

#[test]
fn real_blend_frozen_pool_takes_nothing_new_but_gives_everything_back() {
    let r = real(3_000 * USDC);
    let id = propose(&r, 1_000 * USDC);
    r.pool.set_status(&4); // frozen by the pool's admin
    refused_whole(&r, id);
    all_comes_home(&r);
}

/// The pool's admin queues a new reserve setting; it applies after Blend's one-week wait.
fn reconfigure(r: &Real, change: impl Fn(&mut blend::ReserveConfig)) {
    let mut c = r.pool.get_reserve(&r.usdc.address).config;
    change(&mut c);
    r.pool.queue_set_reserve(&r.usdc.address, &c);
    assert!(r.pool.try_set_reserve(&r.usdc.address).is_err(), "applied without the wait");
    r.env.ledger().set_timestamp(r.env.ledger().timestamp() + 8 * DAY);
    r.pool.set_reserve(&r.usdc.address);
}

#[test]
fn real_blend_disabled_reserve_takes_nothing_new_but_gives_everything_back() {
    let r = real(3_000 * USDC);
    reconfigure(&r, |c| c.enabled = false);
    let id = propose(&r, 1_000 * USDC);
    refused_whole(&r, id);
    all_comes_home(&r);
}

#[test]
fn real_blend_supply_cap_reached_refuses_the_loan_whole() {
    let r = real(3_000 * USDC);
    reconfigure(&r, |c| c.supply_cap = 3_500 * USDC);
    let id = propose(&r, 1_000 * USDC); // 4,000 would be over the new cap
    refused_whole(&r, id);
    all_comes_home(&r);
}

#[test]
fn real_blend_new_rates_change_the_interest_not_the_principal() {
    let r = real(7_000 * USDC);
    borrow(&r, 5_000 * USDC);
    reconfigure(&r, |c| { c.r_base = 0_0001000; c.r_one = 0_0010000; c.max_util = 0_9000000; });
    let then = r.adapter.balance(&r.vault.address);
    r.env.ledger().set_timestamp(r.env.ledger().timestamp() + 30 * DAY);
    assert!(r.adapter.balance(&r.vault.address) >= then && then >= 7_000 * USDC - 1);
    // Utilisation is now near the lower limit; what the pool holds still comes home.
    let cash = r.vault.balance();
    r.vault.recall(&r.vault.agent(), &r.adapter.address, &(1_500 * USDC));
    assert_eq!(r.vault.balance(), cash + 1_500 * USDC);
}

// ------------------------------------------------- pools that misbehave

#[contracttype]
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Fault { None, PaysNothing, PaysShort, BurnsTooMany, MintsNothing, Down }
#[contracttype]
enum BKey { Asset, Rate, Fault, Supply(Address) }

/// Blend's share maths, with one fault at a time.
#[contract]
struct BadPool;
#[contractimpl]
impl BadPool {
    pub fn __constructor(env: Env, asset: Address) {
        env.storage().instance().set(&BKey::Asset, &asset);
        env.storage().instance().set(&BKey::Rate, &SCALAR_12);
        env.storage().instance().set(&BKey::Fault, &Fault::None);
    }
    pub fn set(env: Env, fault: Fault, rate: i128) {
        env.storage().instance().set(&BKey::Fault, &fault);
        env.storage().instance().set(&BKey::Rate, &rate);
    }
    pub fn submit(env: Env, from: Address, spender: Address, to: Address, requests: Vec<Request>) -> Positions {
        spender.require_auth();
        let s = env.storage().instance();
        let (fault, rate): (Fault, i128) = (s.get(&BKey::Fault).unwrap(), s.get(&BKey::Rate).unwrap());
        assert!(fault != Fault::Down, "pool down");
        let t = token::Client::new(&env, &s.get::<_, Address>(&BKey::Asset).unwrap());
        let me = env.current_contract_address();
        let mut mine: i128 = s.get(&BKey::Supply(from.clone())).unwrap_or(0);
        for r in requests.iter() {
            if r.request_type == SUPPLY {
                t.transfer(&spender, &me, &r.amount);
                if fault != Fault::MintsNothing { mine += r.amount * SCALAR_12 / rate; }
            } else {
                let burn = (r.amount * SCALAR_12 + rate - 1) / rate;
                mine -= if fault == Fault::BurnsTooMany { burn * 2 } else { burn };
                match fault {
                    Fault::PaysNothing => {}
                    Fault::PaysShort => t.transfer(&me, &to, &(r.amount - 1)),
                    _ => t.transfer(&me, &to, &r.amount),
                }
            }
        }
        s.set(&BKey::Supply(from.clone()), &mine);
        Self::get_positions(env, from)
    }
    pub fn get_reserve(env: Env, asset: Address) -> Reserve {
        let s = env.storage().instance();
        assert!(s.get::<_, Fault>(&BKey::Fault).unwrap() != Fault::Down, "pool down");
        Reserve {
            asset,
            config: ReserveConfig { index: 0, decimals: 7, c_factor: 0, l_factor: 0, util: 0, max_util: 0, r_base: 0, r_one: 0, r_two: 0, r_three: 0, reactivity: 0, supply_cap: i128::MAX, enabled: true },
            data: ReserveData { d_rate: SCALAR_12, b_rate: s.get(&BKey::Rate).unwrap(), ir_mod: 0, b_supply: 0, d_supply: 0, backstop_credit: 0, last_time: 0 },
            scalar: 10_000_000,
        }
    }
    pub fn get_positions(env: Env, address: Address) -> Positions {
        let mine: i128 = env.storage().instance().get(&BKey::Supply(address)).unwrap_or(0);
        Positions { liabilities: Map::new(&env), collateral: Map::new(&env), supply: Map::from_array(&env, [(0u32, mine)]) }
    }
}

struct Bad<'a> { env: Env, vault: FiscClient<'a>, adapter: BlendAdapterClient<'a>, pool: BadPoolClient<'a>, usdc: TokenClient<'a>, vendor: Address, other: Address }

/// A vault with 5,000 of its 10,000 lent, beside another depositor's 5,000.
fn bad() -> Bad<'static> {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    env.ledger().set_timestamp(T0);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
    let pool = env.register(BadPool, (sac.clone(),));
    let adapter = BlendAdapterClient::new(&env, &env.register(BlendAdapter, (pool.clone(), sac.clone())));
    let policy = Policy { per_payment_cap: 1_000, daily_cap: 1_500, cash_buffer: 2_000 };
    let vid = env.register(Fisc, (Address::generate(&env), Address::generate(&env), T0 + 90 * DAY, Option::<Address>::None, sac.clone(), policy));
    let vault = FiscClient::new(&env, &vid);
    let (vendor, other) = (Address::generate(&env), Address::generate(&env));
    StellarAssetClient::new(&env, &sac).mint(&vid, &10_000);
    StellarAssetClient::new(&env, &sac).mint(&other, &5_000);
    vault.set_payee(&vendor, &PayeeStatus::Approved);
    vault.set_target(&adapter.address, &true);
    fisc_vault::testutils::gate(&env, &vault);
    let id = vault.propose_invest(&adapter.address, &5_000, &0, &fisc_vault::testutils::proof(&env, &vault, 5_000, 0));
    vault.approve_invest(&id);
    adapter.deposit(&other, &5_000);
    Bad { vault, adapter, pool: BadPoolClient::new(&env, &pool), usdc: TokenClient::new(&env, &sac), vendor, other, env }
}

#[test]
fn a_pool_that_does_not_pay_in_full_changes_nothing() {
    for fault in [Fault::PaysNothing, Fault::PaysShort, Fault::BurnsTooMany, Fault::Down] {
        let b = bad();
        b.pool.set(&fault, &SCALAR_12);
        // BurnsTooMany asks for over half, so double the burn is more than the vault's own shares.
        assert!(b.vault.try_recall(&b.vault.agent(), &b.adapter.address, &3_000).is_err(), "{fault:?} was accepted");
        assert_eq!((b.vault.balance(), b.adapter.shares(&b.vault.address), b.adapter.shares(&b.other)), (5_000, 5_000, 5_000), "{fault:?}");
        // Bills do not depend on Blend answering at all.
        let bill = b.vault.add_bill(&b.vendor, &900, &0, &T0, &String::from_str(&b.env, "Hosting"));
        b.vault.pay(&bill);
        assert_eq!(b.usdc.balance(&b.vendor), 900, "{fault:?}");
        // Once the pool behaves again, the money is all still there.
        b.pool.set(&Fault::None, &SCALAR_12);
        b.vault.recall(&b.vault.agent(), &b.adapter.address, &5_000);
        assert_eq!(b.vault.balance(), 9_100, "{fault:?}");
    }
}

#[test]
fn a_loss_in_the_pool_is_shared_by_shares_and_nobody_takes_more_than_theirs() {
    let b = bad();
    b.pool.set(&Fault::None, &(SCALAR_12 * 60 / 100)); // bad debt: each share is worth 0.60
    assert_eq!(b.adapter.balance(&b.vault.address), 3_000);
    assert!(b.vault.try_recall(&b.vault.agent(), &b.adapter.address, &3_001).is_err());
    b.vault.recall(&b.vault.agent(), &b.adapter.address, &3_000);
    assert_eq!(b.vault.balance(), 8_000);
    assert_eq!(b.adapter.balance(&b.other), 3_000, "the other depositor bears only their own loss");
}

/// A limit of the adapter, pinned here so it is not forgotten: it records the shares the pool
/// says it minted and does not compare them with the amount. A pool that keeps a deposit and
/// credits nothing would cost the vault that deposit, and no more. Only the owners can name a
/// pool, and the real Blend refuses such a deposit itself (next test).
#[test]
fn a_dishonest_pool_can_cost_at_most_the_deposit_the_owners_approved() {
    let b = bad();
    b.pool.set(&Fault::MintsNothing, &SCALAR_12);
    let id = b.vault.propose_invest(&b.adapter.address, &1_000, &0, &fisc_vault::testutils::proof(&b.env, &b.vault, 1_000, 0));
    b.vault.approve_invest(&id);
    assert_eq!(b.vault.balance(), 4_000);
    assert_eq!(b.adapter.balance(&b.vault.address), 5_000, "earlier deposits keep their value");
}

#[test]
fn real_blend_refuses_a_deposit_it_would_credit_with_nothing() {
    let r = real(7_000 * USDC);
    borrow(&r, 5_000 * USDC);
    r.env.ledger().set_timestamp(T0 + 60 * DAY); // a share is now worth more than one unit
    let id = propose(&r, 1); // too small to be worth a single share
    refused_whole(&r, id);
}

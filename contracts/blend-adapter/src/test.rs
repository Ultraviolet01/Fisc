extern crate std;
use super::*;
use fisc_vault::{Fisc, FiscClient, Policy};
use soroban_sdk::testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke};
use soroban_sdk::token::{StellarAssetClient, TokenClient};

// A stand-in for a Blend pool with Blend's share maths: supplying mints
// amount / b_rate shares (rounded down), withdrawing burns amount / b_rate
// (rounded up), and interest is a rising b_rate.
#[contracttype]
enum MKey { Asset, Rate, Supply(Address) }

#[contract]
struct MockPool;

#[contractimpl]
impl MockPool {
    pub fn __constructor(env: Env, asset: Address) {
        env.storage().instance().set(&MKey::Asset, &asset);
        env.storage().instance().set(&MKey::Rate, &SCALAR_12);
    }
    pub fn set_rate(env: Env, rate: i128) { env.storage().instance().set(&MKey::Rate, &rate); }
    pub fn submit(env: Env, from: Address, spender: Address, to: Address, requests: Vec<Request>) -> Positions {
        spender.require_auth();
        let rate: i128 = env.storage().instance().get(&MKey::Rate).unwrap();
        let a: Address = env.storage().instance().get(&MKey::Asset).unwrap();
        let t = token::Client::new(&env, &a);
        let mut s: i128 = env.storage().instance().get(&MKey::Supply(from.clone())).unwrap_or(0);
        for r in requests.iter() {
            if r.request_type == SUPPLY {
                t.transfer(&spender, &env.current_contract_address(), &r.amount);
                s += r.amount * SCALAR_12 / rate;
            } else {
                let burn = (r.amount * SCALAR_12 + rate - 1) / rate;
                assert!(burn <= s, "not enough supply");
                s -= burn;
                t.transfer(&env.current_contract_address(), &to, &r.amount);
            }
        }
        env.storage().instance().set(&MKey::Supply(from.clone()), &s);
        Self::get_positions(env, from)
    }
    pub fn get_reserve(env: Env, asset: Address) -> Reserve {
        let rate: i128 = env.storage().instance().get(&MKey::Rate).unwrap();
        Reserve {
            asset,
            config: ReserveConfig { index: 0, decimals: 7, c_factor: 0, l_factor: 0, util: 0, max_util: 0, r_base: 0, r_one: 0, r_two: 0, r_three: 0, reactivity: 0, supply_cap: i128::MAX, enabled: true },
            data: ReserveData { d_rate: SCALAR_12, b_rate: rate, ir_mod: 0, b_supply: 0, d_supply: 0, backstop_credit: 0, last_time: 0 },
            scalar: 10_000_000,
        }
    }
    pub fn get_positions(env: Env, address: Address) -> Positions {
        let s: i128 = env.storage().instance().get(&MKey::Supply(address)).unwrap_or(0);
        Positions { liabilities: Map::new(&env), collateral: Map::new(&env), supply: Map::from_array(&env, [(0u32, s)]) }
    }
}

fn err<T, E>(r: Result<T, Result<soroban_sdk::Error, E>>) -> Error {
    match r {
        Err(Ok(e)) => Error::try_from(e).expect("not an adapter error"),
        _ => panic!("expected a contract error"),
    }
}

const T0: u64 = 1_800_000_000;
const DAY: u64 = 86_400;

struct S<'a> { env: Env, vault: FiscClient<'a>, adapter: BlendAdapterClient<'a>, pool: MockPoolClient<'a>, usdc: TokenClient<'a>, mint: StellarAssetClient<'a> }

fn setup() -> S<'static> {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    env.ledger().set_timestamp(T0);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let pool = env.register(MockPool, (sac.address(),));
    let adapter = env.register(BlendAdapter, (pool.clone(), sac.address()));
    let policy = Policy { per_payment_cap: 1_000, daily_cap: 1_500, cash_buffer: 2_000 };
    let vid = env.register(Fisc, (Address::generate(&env), Address::generate(&env), T0 + 90 * DAY, Option::<Address>::None, sac.address(), policy));
    let mint = StellarAssetClient::new(&env, &sac.address());
    mint.mint(&vid, &10_000);
    let vault = FiscClient::new(&env, &vid);
    vault.set_target(&adapter, &true);
    fisc_vault::testutils::gate(&env, &vault);
    S { vault, adapter: BlendAdapterClient::new(&env, &adapter), pool: MockPoolClient::new(&env, &pool), usdc: TokenClient::new(&env, &sac.address()), mint, env }
}

#[test]
fn the_vault_lends_spare_cash_to_blend_and_earns() {
    let s = setup();
    { let id = s.vault.propose_invest(&s.adapter.address, &8_000, &0, &fisc_vault::testutils::proof(&s.env, &s.vault, 8_000, 0)); s.vault.approve_invest(&id); }
    assert_eq!(s.usdc.balance(&s.vault.address), 2_000);
    assert_eq!(s.usdc.balance(&s.pool.address), 8_000); // the money is in Blend, not the adapter
    assert_eq!(s.usdc.balance(&s.adapter.address), 0);
    assert_eq!(s.adapter.balance(&s.vault.address), 8_000);
    // Blend's share price rises 5%: the vault's balance grows with it.
    s.pool.set_rate(&(SCALAR_12 * 105 / 100));
    s.mint.mint(&s.pool.address, &400); // the borrowers' interest
    assert_eq!(s.adapter.balance(&s.vault.address), 8_400);
    // Recall everything, interest included: Blend pays the vault directly.
    s.vault.recall(&s.vault.owner(), &s.adapter.address, &8_400);
    assert_eq!(s.usdc.balance(&s.vault.address), 10_400);
    assert_eq!(s.adapter.balance(&s.vault.address), 0);
}

#[test]
fn one_depositor_cannot_take_anothers_shares() {
    let s = setup();
    { let id = s.vault.propose_invest(&s.adapter.address, &5_000, &0, &fisc_vault::testutils::proof(&s.env, &s.vault, 5_000, 0)); s.vault.approve_invest(&id); }
    let other = Address::generate(&s.env);
    s.mint.mint(&other, &1_000);
    s.adapter.deposit(&other, &1_000);
    assert_eq!(s.adapter.balance(&other), 1_000);
    assert_eq!(err(s.adapter.try_withdraw(&other, &1_001)), Error::Insufficient);
    s.adapter.withdraw(&other, &1_000);
    assert_eq!(s.usdc.balance(&other), 1_000);
    assert_eq!(s.adapter.balance(&s.vault.address), 5_000); // untouched
}

#[test]
fn rounding_never_overpays() {
    let s = setup();
    s.pool.set_rate(&(SCALAR_12 * 3)); // awkward share price
    { let id = s.vault.propose_invest(&s.adapter.address, &7_999, &0, &fisc_vault::testutils::proof(&s.env, &s.vault, 7_999, 0)); s.vault.approve_invest(&id); }
    let b = s.adapter.balance(&s.vault.address);
    assert!(b <= 7_999 && b >= 7_996, "balance {b}");
    s.vault.recall(&s.vault.owner(), &s.adapter.address, &b);
    assert!(s.adapter.balance(&s.vault.address) >= 0);
    assert_eq!(err(s.adapter.try_withdraw(&s.vault.address, &0)), Error::BadAmount);
}

#[test]
fn invest_and_recall_work_with_real_contract_authorisation() {
    // Only the agent's own signature is mocked; every contract-to-contract
    // authorisation (vault -> adapter -> Blend -> token) must really hold.
    let s = setup();
    let agent = s.vault.agent();
    s.env.set_auths(&[]);
    let amount: i128 = 6_000;
    let seal = fisc_vault::testutils::proof(&s.env, &s.vault, amount, 0);
    let id = s.vault
        .mock_auths(&[MockAuth {
            address: &agent,
            invoke: &MockAuthInvoke { contract: &s.vault.address, fn_name: "propose_invest", args: (s.adapter.address.clone(), amount, 0i128, seal.clone()).into_val(&s.env), sub_invokes: &[] },
        }])
        .propose_invest(&s.adapter.address, &amount, &0, &seal);
    // Nothing moves until the owner approves; that call's authorisation is real too.
    let owner = s.vault.owner();
    s.vault
        .mock_auths(&[MockAuth {
            address: &owner,
            invoke: &MockAuthInvoke { contract: &s.vault.address, fn_name: "approve_invest", args: (id,).into_val(&s.env), sub_invokes: &[] },
        }])
        .approve_invest(&id);
    assert_eq!(s.usdc.balance(&s.pool.address), 6_000);
    assert_eq!(s.adapter.balance(&s.vault.address), 6_000);
    s.vault
        .mock_auths(&[MockAuth {
            address: &agent,
            invoke: &MockAuthInvoke { contract: &s.vault.address, fn_name: "recall", args: (agent.clone(), s.adapter.address.clone(), 1_000i128).into_val(&s.env), sub_invokes: &[] },
        }])
        .recall(&agent, &s.adapter.address, &1_000);
    assert_eq!(s.usdc.balance(&s.vault.address), 5_000);
}

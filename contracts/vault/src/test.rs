extern crate std;

use super::*;
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, Env, IntoVal, String,
};

const DAY: u64 = 24 * 60 * 60;
const T0: u64 = 1_800_000_000;

struct Setup<'a> {
    env: Env,
    vault: FiscClient<'a>,
    usdc: TokenClient<'a>,
    owner: Address,
    agent: Address,
    guardian: Address,
    vendor: Address,
}

fn setup() -> Setup<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(T0);
    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let guardian = Address::generate(&env);
    let vendor = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let usdc = TokenClient::new(&env, &sac.address());
    let policy = Policy { per_payment_cap: 1_000, daily_cap: 1_500, cash_buffer: 2_000 };
    let id = env.register(
        Fisc,
        (owner.clone(), agent.clone(), T0 + 90 * DAY, Some(guardian.clone()), sac.address(), policy),
    );
    let vault = FiscClient::new(&env, &id);
    StellarAssetClient::new(&env, &sac.address()).mint(&id, &10_000);
    vault.set_payee(&vendor, &PayeeStatus::Approved);
    crate::testutils::gate(&env, &vault);
    Setup { env, vault, usdc, owner, agent, guardian, vendor }
}

fn memo(env: &Env) -> String {
    String::from_str(env, "Atlas Cloud hosting")
}

fn err<T>(r: Result<T, Result<soroban_sdk::Error, soroban_sdk::InvokeError>>) -> Error {
    match r {
        Err(Ok(e)) => Error::try_from(e).expect("not a Fisc error"),
        Err(Err(e)) => panic!("host error {e:?}"),
        Ok(_) => panic!("call succeeded but should have been refused"),
    }
}

/// Run one call with only `who`'s signature: auth is checked for real.
fn as_only<'a>(s: &'a Setup, who: &'a Address, fn_name: &'a str, args: soroban_sdk::Vec<soroban_sdk::Val>) -> MockAuth<'a> {
    let _ = s;
    let invoke = std::boxed::Box::leak(std::boxed::Box::new(MockAuthInvoke {
        contract: &s.vault.address,
        fn_name,
        args,
        sub_invokes: &[],
    }));
    MockAuth { address: who, invoke }
}

#[test]
fn agent_pays_a_listed_due_bill_to_its_own_payee() {
    let s = setup();
    let id = s.vault.add_bill(&s.vendor, &400, &(30 * DAY), &T0, &memo(&s.env));
    assert_eq!(s.vault.check(&id), Check::Ok);
    s.vault.pay(&id);
    assert_eq!(s.usdc.balance(&s.vendor), 400);
    assert_eq!(s.vault.balance(), 9_600);
    // The bill moved to next month and is not due again yet.
    assert_eq!(s.vault.bill(&id).unwrap().next_due, T0 + 30 * DAY);
    assert_eq!(err(s.vault.try_pay(&id)), Error::NotDue);
    assert_eq!(s.vault.spent_today(), 400);
}

#[test]
fn one_off_bill_is_paid_once() {
    let s = setup();
    let id = s.vault.add_bill(&s.vendor, &100, &0, &T0, &memo(&s.env));
    s.vault.pay(&id);
    assert_eq!(err(s.vault.try_pay(&id)), Error::BillInactive);
}

#[test]
fn made_up_bill_is_refused() {
    let s = setup();
    assert_eq!(err(s.vault.try_pay(&42)), Error::NoSuchBill);
    assert_eq!(err(s.vault.try_propose(&42, &symbol_short!("x"))), Error::NoSuchBill);
}

#[test]
fn bill_not_yet_due_is_refused_but_early_payment_inside_lead_is_allowed() {
    let s = setup();
    let far = s.vault.add_bill(&s.vendor, &100, &0, &(T0 + 10 * DAY), &memo(&s.env));
    assert_eq!(err(s.vault.try_pay(&far)), Error::NotDue);
    let near = s.vault.add_bill(&s.vendor, &100, &0, &(T0 + 2 * DAY), &memo(&s.env));
    s.vault.pay(&near);
}

#[test]
fn new_payee_cannot_be_paid_by_the_agent_only_proposed() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    let id = s.vault.add_bill(&stranger, &100, &0, &T0, &memo(&s.env));
    assert_eq!(s.vault.check(&id), Check::NewPayee);
    assert_eq!(err(s.vault.try_pay(&id)), Error::NewPayee);
    let pid = s.vault.propose(&id, &symbol_short!("newpayee"));
    s.vault.approve(&pid);
    assert_eq!(s.usdc.balance(&stranger), 100);
}

#[test]
fn blocked_payee_is_refused_even_to_the_owner() {
    let s = setup();
    let id = s.vault.add_bill(&s.vendor, &100, &0, &T0, &memo(&s.env));
    let pid = s.vault.propose(&id, &symbol_short!("lookalike"));
    s.vault.block_payee(&s.guardian, &s.vendor);
    assert_eq!(err(s.vault.try_pay(&id)), Error::PayeeBlocked);
    assert_eq!(err(s.vault.try_approve(&pid)), Error::PayeeBlocked);
    assert_eq!(err(s.vault.try_propose(&id, &symbol_short!("x"))), Error::PayeeBlocked);
    assert_eq!(s.usdc.balance(&s.vendor), 0);
}

#[test]
fn per_payment_cap_daily_cap_and_cash_buffer_hold() {
    let s = setup();
    let big = s.vault.add_bill(&s.vendor, &1_001, &0, &T0, &memo(&s.env));
    assert_eq!(err(s.vault.try_pay(&big)), Error::OverPaymentCap);

    let a = s.vault.add_bill(&s.vendor, &1_000, &0, &T0, &memo(&s.env));
    let b = s.vault.add_bill(&s.vendor, &600, &0, &T0, &memo(&s.env));
    s.vault.pay(&a);
    assert_eq!(err(s.vault.try_pay(&b)), Error::OverDailyCap);
    // The window is rolling: 24 hours later the budget is back.
    s.env.ledger().set_timestamp(T0 + DAY);
    s.vault.pay(&b);

    // Balance is now 8,400; with a 2,000 buffer the agent may not go below.
    s.vault.withdraw(&s.owner, &5_900); // 2,500 left
    s.env.ledger().set_timestamp(T0 + 3 * DAY);
    let c = s.vault.add_bill(&s.vendor, &600, &0, &T0, &memo(&s.env));
    assert_eq!(err(s.vault.try_pay(&c)), Error::BelowCashBuffer);
    // The owner can still decide to pay it.
    let pid = s.vault.propose(&c, &symbol_short!("buffer"));
    s.vault.approve(&pid);
    assert_eq!(s.vault.balance(), 1_900);
}

#[test]
fn paused_vault_pays_nothing_and_only_owner_unpauses() {
    let s = setup();
    let id = s.vault.add_bill(&s.vendor, &100, &0, &T0, &memo(&s.env));
    let pid = s.vault.propose(&id, &symbol_short!("x"));
    s.vault.pause(&s.guardian);
    assert_eq!(err(s.vault.try_pay(&id)), Error::Paused);
    assert_eq!(err(s.vault.try_approve(&pid)), Error::Paused);
    s.vault.unpause();
    s.vault.approve(&pid);
}

#[test]
fn one_open_proposal_per_bill_per_due_date() {
    let s = setup();
    let id = s.vault.add_bill(&s.vendor, &100, &(30 * DAY), &T0, &memo(&s.env));
    let p1 = s.vault.propose(&id, &symbol_short!("x"));
    assert_eq!(err(s.vault.try_propose(&id, &symbol_short!("x"))), Error::AlreadyProposed);
    // A rejection settles that due date: the bill moves to its next one, so the
    // agent cannot raise the same payment again.
    s.vault.reject(&s.guardian, &p1);
    assert_eq!(s.vault.bill(&id).unwrap().next_due, T0 + 30 * DAY);
    assert_eq!(err(s.vault.try_propose(&id, &symbol_short!("x"))), Error::NotDue);
    assert_eq!(err(s.vault.try_pay(&id)), Error::NotDue);
    assert_eq!(err(s.vault.try_reject(&s.guardian, &p1)), Error::ProposalClosed);
    // Next period it is due again and may be proposed afresh.
    s.env.ledger().set_timestamp(T0 + 30 * DAY);
    let p2 = s.vault.propose(&id, &symbol_short!("x"));
    assert_ne!(p1, p2);
}

#[test]
fn rejecting_a_one_off_bill_closes_it() {
    let s = setup();
    let id = s.vault.add_bill(&s.vendor, &100, &0, &T0, &memo(&s.env));
    let pid = s.vault.propose(&id, &symbol_short!("x"));
    s.vault.reject(&s.guardian, &pid);
    assert!(!s.vault.bill(&id).unwrap().active);
    assert_eq!(err(s.vault.try_propose(&id, &symbol_short!("x"))), Error::BillInactive);
    assert_eq!(err(s.vault.try_pay(&id)), Error::BillInactive);
}

#[test]
fn rejecting_a_stale_proposal_leaves_the_edited_bill_alone() {
    let s = setup();
    let id = s.vault.add_bill(&s.vendor, &100, &(30 * DAY), &T0, &memo(&s.env));
    let pid = s.vault.propose(&id, &symbol_short!("x"));
    s.vault.update_bill(&id, &s.vendor, &120, &(30 * DAY), &T0);
    s.vault.reject(&s.guardian, &pid);
    let b = s.vault.bill(&id).unwrap();
    assert!(b.active);
    assert_eq!(b.next_due, T0);
}

#[test]
fn proposal_goes_stale_if_the_owner_edits_the_bill() {
    let s = setup();
    let id = s.vault.add_bill(&s.vendor, &100, &0, &T0, &memo(&s.env));
    let pid = s.vault.propose(&id, &symbol_short!("x"));
    let other = Address::generate(&s.env);
    s.vault.update_bill(&id, &other, &100, &0, &T0);
    assert_eq!(err(s.vault.try_approve(&pid)), Error::ProposalStale);
    assert_eq!(s.usdc.balance(&other), 0);
}

#[test]
fn a_proposal_cannot_be_approved_twice() {
    let s = setup();
    let id = s.vault.add_bill(&s.vendor, &100, &(30 * DAY), &T0, &memo(&s.env));
    let pid = s.vault.propose(&id, &symbol_short!("x"));
    s.vault.approve(&pid);
    assert_eq!(err(s.vault.try_approve(&pid)), Error::ProposalClosed);
    assert_eq!(s.usdc.balance(&s.vendor), 100);
}

/// Fisc's agent can only name bill ids; it has no way to choose a payee or
/// an amount, so a thousand fake invoices pay nothing.
#[test]
fn hijacked_agent_inventing_invoices_pays_nothing() {
    let s = setup();
    let id = s.vault.add_bill(&s.vendor, &400, &(30 * DAY), &T0, &memo(&s.env));
    s.vault.pay(&id);
    for fake in 0..50u32 {
        assert!(s.vault.try_pay(&(id + 1 + fake)).is_err());
        assert!(s.vault.try_pay(&id).is_err()); // the real bill again: not due
    }
    assert_eq!(s.usdc.balance(&s.vendor), 400);
    assert_eq!(s.vault.balance(), 9_600);
}

#[test]
fn agent_key_cannot_call_owner_functions() {
    let s = setup();
    let a = &s.agent;
    let v = &s.vault;
    let attacker_payee = Address::generate(&s.env);
    let pol = Policy { per_payment_cap: i128::MAX, daily_cap: i128::MAX, cash_buffer: 0 };

    macro_rules! refused {
        ($call:ident, $name:literal, ($($arg:expr),*)) => {{
            let args = ($($arg.clone(),)*).into_val(&s.env);
            let r = v.mock_auths(&[as_only(&s, a, $name, args)]).$call($(&$arg),*);
            assert!(r.is_err(), concat!("agent key could call ", $name));
        }};
    }
    refused!(try_withdraw, "withdraw", (attacker_payee, 1_000i128));
    refused!(try_set_payee, "set_payee", (attacker_payee, PayeeStatus::Approved));
    refused!(try_set_policy, "set_policy", (pol));
    refused!(try_add_bill, "add_bill", (attacker_payee, 1_000i128, 0u64, T0, memo(&s.env)));
    refused!(try_set_agent, "set_agent", (attacker_payee, u64::MAX));
    refused!(try_set_target, "set_target", (attacker_payee, true));
    refused!(try_set_guardian, "set_guardian", (Some(attacker_payee.clone())));
    refused!(try_unpause, "unpause", ());
    refused!(try_approve, "approve", (1u32));
    refused!(try_pause, "pause", (a));
    refused!(try_block_payee, "block_payee", (a, s.vendor));
    assert_eq!(s.vault.balance(), 10_000);
}

#[test]
fn guardian_can_only_make_things_stricter() {
    let s = setup();
    let g = &s.guardian;
    let v = &s.vault;
    let id = s.vault.add_bill(&s.vendor, &100, &0, &T0, &memo(&s.env));
    let pid = s.vault.propose(&id, &symbol_short!("x"));

    // Allowed: pause, block, reject.
    v.mock_auths(&[as_only(&s, g, "pause", (g.clone(),).into_val(&s.env))]).pause(g);
    v.mock_auths(&[as_only(&s, g, "reject", (g.clone(), pid).into_val(&s.env))]).reject(g, &pid);
    v.mock_auths(&[as_only(&s, g, "block_payee", (g.clone(), s.vendor.clone()).into_val(&s.env))])
        .block_payee(g, &s.vendor);

    // Refused: everything that loosens or moves money.
    assert!(v.mock_auths(&[as_only(&s, g, "unpause", ().into_val(&s.env))]).try_unpause().is_err());
    assert!(v
        .mock_auths(&[as_only(&s, g, "withdraw", (g.clone(), 1i128).into_val(&s.env))])
        .try_withdraw(g, &1)
        .is_err());
    assert!(v
        .mock_auths(&[as_only(&s, g, "set_payee", (s.vendor.clone(), PayeeStatus::Approved).into_val(&s.env))])
        .try_set_payee(&s.vendor, &PayeeStatus::Approved)
        .is_err());
    assert!(v.mock_auths(&[as_only(&s, g, "approve", (pid,).into_val(&s.env))]).try_approve(&pid).is_err());
    assert!(v.paused());
}

#[test]
fn outsider_cannot_pause_or_pretend_to_be_guardian() {
    let s = setup();
    let o = Address::generate(&s.env);
    let r = s.vault.mock_auths(&[as_only(&s, &o, "pause", (o.clone(),).into_val(&s.env))]).try_pause(&o);
    assert!(r.is_err());
    // Naming the guardian without its signature fails too.
    let r = s
        .vault
        .mock_auths(&[as_only(&s, &o, "pause", (s.guardian.clone(),).into_val(&s.env))])
        .try_pause(&s.guardian);
    assert!(r.is_err());
    assert!(!s.vault.paused());
}

#[test]
fn only_the_agent_key_can_pay_or_propose() {
    let s = setup();
    let id = s.vault.add_bill(&s.vendor, &100, &0, &T0, &memo(&s.env));
    let o = Address::generate(&s.env);
    let r = s.vault.mock_auths(&[as_only(&s, &o, "pay", (id,).into_val(&s.env))]).try_pay(&id);
    assert!(r.is_err());
    let r = s
        .vault
        .mock_auths(&[as_only(&s, &o, "propose", (id, symbol_short!("x")).into_val(&s.env))])
        .try_propose(&id, &symbol_short!("x"));
    assert!(r.is_err());
    // The real agent key works.
    s.vault
        .mock_auths(&[as_only(&s, &s.agent, "pay", (id,).into_val(&s.env))])
        .pay(&id);
    assert_eq!(s.usdc.balance(&s.vendor), 100);
}

#[test]
fn bad_inputs_are_refused() {
    let s = setup();
    assert_eq!(err(s.vault.try_add_bill(&s.vendor, &0, &0, &T0, &memo(&s.env))), Error::BadAmount);
    assert_eq!(err(s.vault.try_withdraw(&s.owner, &-5)), Error::BadAmount);
    let bad = Policy { per_payment_cap: -1, daily_cap: 0, cash_buffer: 0 };
    assert_eq!(err(s.vault.try_set_policy(&bad)), Error::BadPolicy);
}

#[test]
fn views_list_bills_and_proposals() {
    let s = setup();
    let a = s.vault.add_bill(&s.vendor, &100, &0, &T0, &memo(&s.env));
    s.vault.add_bill(&s.vendor, &200, &0, &T0, &memo(&s.env));
    s.vault.propose(&a, &symbol_short!("x"));
    assert_eq!(s.vault.bills().len(), 2);
    assert_eq!(s.vault.proposals().len(), 1);
    assert_eq!(s.vault.payee(&s.vendor), PayeeStatus::Approved);
    assert_eq!(s.vault.owner(), s.owner);
    assert_eq!(s.vault.agent(), s.agent);
    assert_eq!(s.vault.guardian(), Some(s.guardian.clone()));
}

// ------------------------------------------------------------- agent session

#[test]
fn expired_agent_key_can_do_nothing() {
    let s = setup();
    let id = s.vault.add_bill(&s.vendor, &100, &0, &T0, &memo(&s.env));
    s.env.ledger().set_timestamp(T0 + 90 * DAY);
    assert_eq!(err(s.vault.try_pay(&id)), Error::AgentExpired);
    assert_eq!(err(s.vault.try_propose(&id, &symbol_short!("x"))), Error::AgentExpired);
    // The owner renews the session.
    s.vault.set_agent(&s.agent, &(T0 + 120 * DAY));
    s.vault.update_bill(&id, &s.vendor, &100, &0, &(T0 + 90 * DAY));
    s.vault.pay(&id);
}

// ------------------------------------------------------------- idle cash

fn savings(s: &Setup, rate_bps: u32) -> fisc_savings::SavingsClient<'static> {
    let id = s.env.register(fisc_savings::Savings, (s.usdc.address.clone(), rate_bps));
    fisc_savings::SavingsClient::new(&s.env, &id)
}

#[test]
fn agent_invests_only_spare_cash_into_an_allowed_target() {
    let s = setup();
    let sv = savings(&s, 1_000); // 10% a year
    // Balance 10,000, buffer 2,000, a 1,500 bill due in 10 days: spare is 6,500.
    s.vault.add_bill(&s.vendor, &1_500, &0, &(T0 + 10 * DAY), &memo(&s.env));
    assert_eq!(s.vault.spare(), 6_500);
    assert_eq!(err(s.vault.try_propose_invest(&sv.address, &100, &0, &crate::testutils::proof(&s.env, &s.vault, 100, 0))), Error::TargetNotAllowed);
    s.vault.set_target(&sv.address, &true);
    assert_eq!(err(s.vault.try_propose_invest(&sv.address, &6_501, &0, &crate::testutils::proof(&s.env, &s.vault, 6_501, 0))), Error::OverSpareCash);
    { let id = s.vault.propose_invest(&sv.address, &6_500, &0, &crate::testutils::proof(&s.env, &s.vault, 6_500, 0)); s.vault.approve_invest(&id); }
    assert_eq!(s.vault.balance(), 3_500);
    assert_eq!(s.vault.spare(), 0);
    assert_eq!(sv.balance(&s.vault.address), 6_500);
    assert_eq!(s.vault.positions().get(0).unwrap().1, 6_500);
}

#[test]
fn bills_due_beyond_the_horizon_do_not_lock_cash() {
    let s = setup();
    s.vault.add_bill(&s.vendor, &1_500, &0, &(T0 + 30 * DAY), &memo(&s.env));
    assert_eq!(s.vault.spare(), 8_000);
}

#[test]
fn savings_accrue_and_recall_brings_cash_home() {
    let s = setup();
    let sv = savings(&s, 1_000);
    StellarAssetClient::new(&s.env, &s.usdc.address).mint(&sv.address, &10_000); // interest reserve
    s.vault.set_target(&sv.address, &true);
    { let id = s.vault.propose_invest(&sv.address, &8_000, &0, &crate::testutils::proof(&s.env, &s.vault, 8_000, 0)); s.vault.approve_invest(&id); }
    s.env.ledger().set_timestamp(T0 + 365 * DAY / 2);
    s.vault.set_agent(&s.agent, &(T0 + 365 * DAY));
    assert_eq!(sv.balance(&s.vault.address), 8_400); // half a year at 10%
    s.vault.recall(&s.agent, &sv.address, &8_400);
    assert_eq!(s.vault.balance(), 10_400);
    assert_eq!(sv.balance(&s.vault.address), 0);
}

#[test]
fn owner_can_recall_but_outsiders_cannot_and_expired_agent_cannot_invest() {
    let s = setup();
    let sv = savings(&s, 0);
    s.vault.set_target(&sv.address, &true);
    { let id = s.vault.propose_invest(&sv.address, &1_000, &0, &crate::testutils::proof(&s.env, &s.vault, 1_000, 0)); s.vault.approve_invest(&id); }
    let o = Address::generate(&s.env);
    assert_eq!(err(s.vault.try_recall(&o, &sv.address, &1_000)), Error::NotOwnerOrAgent);
    s.vault.recall(&s.owner, &sv.address, &500);
    s.env.ledger().set_timestamp(T0 + 91 * DAY);
    assert_eq!(err(s.vault.try_propose_invest(&sv.address, &100, &0, &crate::testutils::proof(&s.env, &s.vault, 100, 0))), Error::AgentExpired);
    assert_eq!(err(s.vault.try_recall(&s.agent, &sv.address, &100)), Error::AgentExpired);
    s.vault.recall(&s.owner, &sv.address, &500);
    assert_eq!(s.vault.balance(), 10_000);
}

#[test]
fn a_forbidden_target_takes_no_new_money_and_pause_stops_investing() {
    let s = setup();
    let sv = savings(&s, 0);
    s.vault.set_target(&sv.address, &true);
    { let id = s.vault.propose_invest(&sv.address, &1_000, &0, &crate::testutils::proof(&s.env, &s.vault, 1_000, 0)); s.vault.approve_invest(&id); }
    s.vault.set_target(&sv.address, &false);
    assert_eq!(err(s.vault.try_propose_invest(&sv.address, &1, &0, &crate::testutils::proof(&s.env, &s.vault, 1, 0))), Error::TargetNotAllowed);
    s.vault.set_target(&sv.address, &true);
    s.vault.pause(&s.guardian);
    assert_eq!(err(s.vault.try_propose_invest(&sv.address, &1, &0, &crate::testutils::proof(&s.env, &s.vault, 1, 0))), Error::Paused);
}

#[test]
fn invested_cash_cannot_be_used_to_dodge_the_buffer() {
    // Money in savings is not liquid: bills still need the buffer intact in the vault.
    let s = setup();
    let sv = savings(&s, 0);
    s.vault.set_target(&sv.address, &true);
    { let id = s.vault.propose_invest(&sv.address, &8_000, &0, &crate::testutils::proof(&s.env, &s.vault, 8_000, 0)); s.vault.approve_invest(&id); } // 2,000 left = the buffer
    let id = s.vault.add_bill(&s.vendor, &100, &0, &T0, &memo(&s.env));
    assert_eq!(err(s.vault.try_pay(&id)), Error::BelowCashBuffer);
}

// ------------------------------------------------------------- the risk proof

#[test]
fn investing_needs_a_valid_unused_proof_inside_the_limit() {
    use crate::testutils::{proof, LIMIT_BPS};
    let s = setup();
    let sv = savings(&s, 0);
    s.vault.set_target(&sv.address, &true);
    let amount = 1_000i128;
    // A forged proof, or one made for another amount, is refused by the verifier.
    let fake = Bytes::from_array(&s.env, &[1; 32]);
    assert!(s.vault.try_propose_invest(&sv.address, &amount, &0, &fake).is_err());
    assert!(s.vault.try_propose_invest(&sv.address, &amount, &0, &proof(&s.env, &s.vault, 999, 0)).is_err());
    // A value at risk over the owners' limit is refused before the proof is checked.
    let over = amount * LIMIT_BPS as i128 / 10_000 + 1;
    assert_eq!(err(s.vault.try_propose_invest(&sv.address, &amount, &over, &proof(&s.env, &s.vault, amount, over))), Error::OverRiskLimit);
    // A good proof works once.
    let p = proof(&s.env, &s.vault, amount, 50);
    { let id = s.vault.propose_invest(&sv.address, &amount, &50, &p); s.vault.approve_invest(&id); }
    assert_eq!(err(s.vault.try_propose_invest(&sv.address, &amount, &50, &p)), Error::ProofUsed);
}

#[test]
fn no_policy_or_stale_prices_means_no_investing() {
    use crate::testutils::proof;
    let s = setup();
    let sv = savings(&s, 0);
    s.vault.set_target(&sv.address, &true);
    let p = proof(&s.env, &s.vault, 1_000, 0);
    // Prices older than two hours: refused.
    s.env.ledger().set_timestamp(T0 + 3 * 60 * 60);
    assert_eq!(err(s.vault.try_propose_invest(&sv.address, &1_000, &0, &p)), Error::StalePrices);
    // Prices dated after the ledger: refused too.
    s.env.ledger().set_timestamp(T0 - 1);
    assert_eq!(err(s.vault.try_propose_invest(&sv.address, &1_000, &0, &p)), Error::StalePrices);
    // A vault without a risk policy never invests.
    let env = &s.env;
    let other = env.register(Fisc, (s.owner.clone(), s.agent.clone(), T0 + 90 * DAY, Option::<Address>::None, s.usdc.address.clone(), Policy { per_payment_cap: 1, daily_cap: 1, cash_buffer: 0 }));
    let v2 = FiscClient::new(env, &other);
    v2.set_target(&sv.address, &true);
    assert_eq!(err(v2.try_propose_invest(&sv.address, &0, &0, &p)), Error::BadAmount);
    StellarAssetClient::new(env, &s.usdc.address).mint(&other, &100);
    assert_eq!(err(v2.try_propose_invest(&sv.address, &10, &0, &p)), Error::NoRiskPolicy);
    assert_eq!(v2.risk(), None);
}

#[test]
fn investing_waits_for_the_owners_and_one_proposal_at_a_time() {
    let s = setup();
    let sv = savings(&s, 1_000);
    s.vault.set_target(&sv.address, &true);
    let p = |amount: i128| crate::testutils::proof(&s.env, &s.vault, amount, 0);
    // The agent's proposal moves nothing.
    let id = s.vault.propose_invest(&sv.address, &1_000, &0, &p(1_000));
    assert_eq!(s.vault.balance(), 10_000);
    assert_eq!(s.vault.open_investment().unwrap().amount, 1_000);
    assert_eq!(err(s.vault.try_propose_invest(&sv.address, &500, &0, &p(500))), Error::InvestPending);
    // The guardian can turn it down; then the agent may propose again.
    s.vault.reject_invest(&s.guardian, &id);
    assert_eq!(s.vault.invest_proposal(&id).unwrap().status, ProposalStatus::Rejected);
    assert_eq!(err(s.vault.try_approve_invest(&id)), Error::ProposalClosed);
    assert_eq!(s.vault.open_investment(), None);
    assert_eq!(s.vault.last_investment().unwrap().id, id);
    let id2 = s.vault.propose_invest(&sv.address, &500, &0, &p(500));
    // After 24 hours the proof's prices are stale: no approval.
    s.env.ledger().with_mut(|l| l.timestamp += INVEST_TTL_SECS);
    assert_eq!(err(s.vault.try_approve_invest(&id2)), Error::InvestExpired);
    // An expired proposal does not block a fresh one.
    crate::testutils::gate(&s.env, &s.vault);
    let id3 = s.vault.propose_invest(&sv.address, &700, &0, &p(700));
    s.vault.approve_invest(&id3);
    assert_eq!(sv.balance(&s.vault.address), 700);
    assert_eq!(s.vault.invest_proposal(&id3).unwrap().status, ProposalStatus::Approved);
}

#[test]
fn only_the_owner_approves_an_investment() {
    let s = setup();
    let sv = savings(&s, 1_000);
    s.vault.set_target(&sv.address, &true);
    let id = s.vault.propose_invest(&sv.address, &1_000, &0, &crate::testutils::proof(&s.env, &s.vault, 1_000, 0));
    s.env.set_auths(&[]);
    let r = s.vault
        .mock_auths(&[MockAuth { address: &s.agent, invoke: &MockAuthInvoke { contract: &s.vault.address, fn_name: "approve_invest", args: (id,).into_val(&s.env), sub_invokes: &[] } }])
        .try_approve_invest(&id);
    assert!(r.is_err());
    assert_eq!(s.vault.balance(), 10_000);
}

#[test]
fn a_weekly_bill_reserves_every_installment_inside_the_horizon() {
    let s = setup();
    // 10,000 held, buffer 2,000. A weekly 1,000 bill first due in 2 days falls
    // due on days 2 and 9 inside the 14-day horizon: 2,000 reserved, not 1,000.
    s.vault.add_bill(&s.vendor, &1_000, &(7 * DAY), &(T0 + 2 * DAY), &memo(&s.env));
    assert_eq!(s.vault.due_soon(), 2_000);
    assert_eq!(s.vault.spare(), 6_000);
}

#[test]
fn arrears_go_to_the_owners_one_installment_at_a_time() {
    let s = setup();
    s.vault.set_payee(&s.vendor, &PayeeStatus::Approved);
    let id = s.vault.add_bill(&s.vendor, &500, &(30 * DAY), &T0, &memo(&s.env));
    // Three months later the bill is three installments behind.
    s.env.ledger().with_mut(|l| l.timestamp = T0 + 61 * DAY);
    assert_eq!(s.vault.check(&id), Check::Arrears);
    assert_eq!(err(s.vault.try_pay(&id)), Error::Arrears);
    // The agent may only propose it; the owner approves one installment.
    let p = s.vault.propose(&id, &Symbol::new(&s.env, "arrears"));
    s.vault.approve(&p);
    assert_eq!(s.vault.balance(), 9_500);
    assert_eq!(s.vault.bill(&id).unwrap().next_due, T0 + 30 * DAY);
    // One installment behind is ordinary: the agent pays it alone.
    let p2 = s.vault.propose(&id, &Symbol::new(&s.env, "arrears"));
    s.vault.approve(&p2);
    assert_eq!(s.vault.check(&id), Check::Ok);
    s.vault.pay(&id);
    assert_eq!(s.vault.balance(), 8_500);
}

#[test]
fn an_investment_cannot_be_approved_on_old_prices() {
    let s = setup();
    let sv = savings(&s, 1_000);
    s.vault.set_target(&sv.address, &true);
    let id = s.vault.propose_invest(&sv.address, &1_000, &0, &crate::testutils::proof(&s.env, &s.vault, 1_000, 0));
    let prices_at = s.vault.invest_proposal(&id).unwrap().prices_at;
    // Approval is held to the same 2-hour price age a proof must meet, not longer.
    assert_eq!(INVEST_TTL_SECS, crate::MAX_PRICE_AGE_SECS);
    s.env.ledger().with_mut(|l| l.timestamp = prices_at + 2 * 3600);
    assert_eq!(err(s.vault.try_approve_invest(&id)), Error::InvestExpired);
    assert_eq!(s.vault.balance(), 10_000);
}

#[test]
fn an_investment_approved_on_fresh_prices_moves() {
    let s = setup();
    let sv = savings(&s, 1_000);
    s.vault.set_target(&sv.address, &true);
    let id = s.vault.propose_invest(&sv.address, &1_000, &0, &crate::testutils::proof(&s.env, &s.vault, 1_000, 0));
    let prices_at = s.vault.invest_proposal(&id).unwrap().prices_at;
    s.env.ledger().with_mut(|l| l.timestamp = prices_at + 2 * 3600 - 1);
    s.vault.approve_invest(&id);
    assert_eq!(s.vault.balance(), 9_000);
}

#[test]
fn an_hourly_bill_reserves_every_installment_not_just_64() {
    let s = setup();
    // Due in 1 hour, every hour: 14 days hold 336 installments (hours 1..=336).
    s.vault.add_bill(&s.vendor, &10, &3_600, &(T0 + 3_600), &memo(&s.env));
    assert_eq!(s.vault.due_soon(), 3_360);
}

#[test]
fn an_expired_investment_proposal_stops_waiting() {
    let s = setup();
    let sv = savings(&s, 1_000);
    s.vault.set_target(&sv.address, &true);
    let id = s.vault.propose_invest(&sv.address, &1_000, &0, &crate::testutils::proof(&s.env, &s.vault, 1_000, 0));
    assert_eq!(s.vault.open_investment().unwrap().id, id);
    let at = s.vault.invest_proposal(&id).unwrap().prices_at;
    s.env.ledger().with_mut(|l| l.timestamp = at + INVEST_TTL_SECS);
    assert_eq!(s.vault.open_investment(), None);
    // ...and the agent may propose again on fresh prices.
    crate::testutils::gate(&s.env, &s.vault);
    s.vault.propose_invest(&sv.address, &500, &0, &crate::testutils::proof(&s.env, &s.vault, 500, 0));
}

#[test]
fn recall_only_calls_a_destination_the_owners_named() {
    let s = setup();
    let sv = savings(&s, 1_000);
    // Never allowed: refused before the vault calls it.
    assert_eq!(err(s.vault.try_recall(&s.agent, &sv.address, &1)), Error::TargetNotAllowed);
    // Allowed, invested, then forbidden: the money can still come home.
    s.vault.set_target(&sv.address, &true);
    let id = s.vault.propose_invest(&sv.address, &1_000, &0, &crate::testutils::proof(&s.env, &s.vault, 1_000, 0));
    s.vault.approve_invest(&id);
    s.vault.set_target(&sv.address, &false);
    s.vault.recall(&s.agent, &sv.address, &1_000);
    assert_eq!(s.vault.balance(), 10_000);
}

// ------------------------------------------------------------ randomised sequences

/// xorshift64*: a fixed seed, so a failing sequence replays exactly.
struct Rng(u64);
impl Rng {
    fn below(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545F4914F6CDD1D) % n
    }
}

/// Random sequences of bills (approved, new and blocked payees; one-off and repeating),
/// agent payments, time jumps, owner withdrawals, deposits and guardian pauses. After
/// every step: an agent payment that went through kept every limit (per payment, the
/// rolling 24 hours, the cash buffer, an approved payee, not paused, paid once), and a
/// refused one moved nothing. 300 sequences of 40 steps.
#[test]
fn fuzz_no_sequence_of_calls_lets_the_agent_break_a_limit() {
    let mut r = Rng(0x5641_554C_5446_5A5A);
    let (mut paid, mut refused) = (0u32, 0u32);
    for seq in 0..300 {
        let s = setup();
        let sac = s.usdc.address.clone();
        let stranger = Address::generate(&s.env);
        let blocked = Address::generate(&s.env);
        s.vault.set_payee(&blocked, &PayeeStatus::Blocked);
        let payees = [s.vendor.clone(), stranger.clone(), blocked.clone()];
        let mut bills: std::vec::Vec<(u32, usize, i128, bool)> = std::vec::Vec::new(); // id, payee, amount, one-off
        let mut paid_once: std::vec::Vec<u32> = std::vec::Vec::new();
        let mut spends: std::vec::Vec<(u64, i128)> = std::vec::Vec::new();
        let mut paused = false;
        for step in 0..40 {
            let now = s.env.ledger().timestamp();
            let at = || std::format!("sequence {seq}, step {step}");
            match r.below(10) {
                0 | 1 => {
                    let p = [0, 0, 0, 1, 2][r.below(5) as usize];
                    let amount = 1 + r.below(1_400) as i128;
                    let one_off = r.below(2) == 0;
                    let period = if one_off { 0 } else { DAY * (1 + r.below(30)) };
                    let id = s.vault.add_bill(&payees[p], &amount, &period, &(now + r.below(5 * DAY)), &memo(&s.env));
                    bills.push((id, p, amount, one_off));
                }
                2..=5 if !bills.is_empty() => {
                    let (id, p, amount, one_off) = bills[r.below(bills.len() as u64) as usize];
                    let (vault0, payee0) = (s.vault.balance(), s.usdc.balance(&payees[p]));
                    let window: i128 = spends.iter().filter(|(t, _)| t + DAY > now).map(|(_, a)| a).sum();
                    match s.vault.try_pay(&id) {
                        Ok(_) => {
                            assert!(amount <= 1_000, "{}: over the per-payment cap", at());
                            assert!(window + amount <= 1_500, "{}: over the 24-hour cap ({window} + {amount})", at());
                            assert!(s.vault.balance() >= 2_000, "{}: below the cash buffer", at());
                            assert_eq!(p, 0, "{}: paid a payee the owners did not approve", at());
                            assert!(!paused, "{}: paid while paused", at());
                            assert!(!(one_off && paid_once.contains(&id)), "{}: a one-off bill paid twice", at());
                            assert_eq!(s.vault.balance(), vault0 - amount, "{}", at());
                            assert_eq!(s.usdc.balance(&payees[p]), payee0 + amount, "{}", at());
                            spends.push((now, amount));
                            paid_once.push(id);
                            paid += 1;
                        }
                        Err(_) => {
                            assert_eq!(s.vault.balance(), vault0, "{}: a refused payment moved money", at());
                            assert_eq!(s.usdc.balance(&payees[p]), payee0, "{}", at());
                            refused += 1;
                        }
                    }
                }
                6 => s.env.ledger().set_timestamp(now + r.below(30 * 60 * 60)),
                7 => {
                    let _ = s.vault.try_withdraw(&s.owner, &(r.below(3_000) as i128 + 1));
                }
                8 => StellarAssetClient::new(&s.env, &sac).mint(&s.vault.address, &(r.below(3_000) as i128 + 1)),
                _ => {
                    if paused {
                        s.vault.unpause();
                    } else {
                        s.vault.pause(&s.guardian);
                    }
                    paused = !paused;
                }
            }
        }
    }
    // Both outcomes are exercised many times over, so the checks above are not vacuous.
    std::println!("fuzz: {paid} payments went through, {refused} were refused");
    assert!(paid > 300 && refused > 300, "paid {paid}, refused {refused}");
}

// ------------------------------------------------------------ caps

#[test]
fn at_most_50_active_bills_and_closing_one_frees_a_place() {
    let s = setup();
    let ids: std::vec::Vec<u32> = (0..MAX_ACTIVE_BILLS).map(|i| s.vault.add_bill(&s.vendor, &(10 + i as i128), &(30 * DAY), &(T0 + 20 * DAY), &memo(&s.env))).collect();
    assert_eq!(err(s.vault.try_add_bill(&s.vendor, &10, &0, &T0, &memo(&s.env))), Error::TooManyBills);
    // Removing one frees a place, and bringing a closed bill back counts against the cap too.
    s.vault.remove_bill(&ids[0]);
    let extra = s.vault.add_bill(&s.vendor, &10, &0, &T0, &memo(&s.env));
    assert_eq!(err(s.vault.try_update_bill(&ids[0], &s.vendor, &10, &0, &T0)), Error::TooManyBills);
    // A one-off bill paid closes, and its place is free again.
    s.vault.pay(&extra);
    s.vault.update_bill(&ids[0], &s.vendor, &10, &0, &T0);
    assert_eq!(err(s.vault.try_add_bill(&s.vendor, &10, &0, &T0, &memo(&s.env))), Error::TooManyBills);
}

#[test]
fn at_most_50_proposals_wait_and_settling_one_frees_a_slot() {
    let s = setup();
    let stranger = Address::generate(&s.env); // not approved: every bill to it is proposed
    let bills: std::vec::Vec<u32> = (0..MAX_ACTIVE_BILLS).map(|_| s.vault.add_bill(&stranger, &10, &(30 * DAY), &T0, &memo(&s.env))).collect();
    let pids: std::vec::Vec<u32> = bills.iter().take(MAX_OPEN_PROPOSALS as usize).map(|b| s.vault.propose(b, &symbol_short!("new"))).collect();
    // Removing bills and adding new ones does not make room: the waiting proposals still count.
    s.vault.remove_bill(&bills[0]);
    let more = s.vault.add_bill(&stranger, &10, &0, &T0, &memo(&s.env));
    assert_eq!(err(s.vault.try_propose(&more, &symbol_short!("new"))), Error::TooManyProposals);
    // Rejecting one frees a slot; so does approving one.
    s.vault.reject(&s.guardian, &pids[1]);
    s.vault.propose(&more, &symbol_short!("new"));
    s.vault.set_payee(&stranger, &PayeeStatus::Approved);
    s.vault.approve(&pids[2]);
    s.vault.remove_bill(&bills[3]); // the bill cap is full too: make a place
    let last = s.vault.add_bill(&stranger, &10, &0, &T0, &memo(&s.env));
    s.vault.propose(&last, &symbol_short!("new"));
    let open = s.vault.proposals().iter().filter(|p| p.status == ProposalStatus::Open).count();
    assert_eq!(open, MAX_OPEN_PROPOSALS as usize);
}

#[test]
fn the_lists_stay_bounded_however_long_the_vault_runs() {
    let s = setup();
    StellarAssetClient::new(&s.env, &s.usdc.address).mint(&s.vault.address, &1_000_000);
    let stranger = Address::generate(&s.env);
    let rent = s.vault.add_bill(&s.vendor, &5, &DAY, &T0, &memo(&s.env)); // stays active throughout
    for day in 0..80u64 {
        // (inside the test agent key's 90 days)
        s.env.ledger().set_timestamp(T0 + day * DAY);
        for _ in 0..3 {
            let b = s.vault.add_bill(&s.vendor, &5, &0, &(T0 + day * DAY), &memo(&s.env));
            s.vault.pay(&b);
        }
        for _ in 0..2 {
            let q = s.vault.add_bill(&stranger, &5, &0, &(T0 + day * DAY), &memo(&s.env));
            let p = s.vault.propose(&q, &symbol_short!("new"));
            s.vault.reject(&s.guardian, &p);
        }
    }
    assert!(s.vault.bill(&400).is_some() && s.vault.proposal(&160).is_some()); // 400 bills and 160 proposals made
    let bills = s.vault.bills();
    let props = s.vault.proposals();
    assert!(bills.len() <= MAX_ACTIVE_BILLS + RECENT, "{} bills listed", bills.len());
    assert!(props.len() <= MAX_OPEN_PROPOSALS + RECENT, "{} proposals listed", props.len());
    // The oldest active bill is still listed, and old records stay readable one by one.
    assert_eq!(bills.get(0).unwrap().id, rent);
    assert!(s.vault.bill(&2).is_some() && s.vault.proposal(&1).is_some());
    // Listed oldest first.
    let ids: std::vec::Vec<u32> = bills.iter().map(|b| b.id).collect();
    assert!(ids.windows(2).all(|w| w[0] < w[1]));
}

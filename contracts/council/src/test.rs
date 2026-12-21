extern crate std;
use super::*;
use fisc_vault::{Fisc, FiscClient, Policy};
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{vec, IntoVal};

const T0: u64 = 1_800_000_000;
const DAY: u64 = 86_400;

struct S<'a> {
    env: Env,
    council: CouncilClient<'a>,
    vault: FiscClient<'a>,
    usdc: TokenClient<'a>,
    m: [Address; 3],
}

fn setup() -> S<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(T0);
    let m = [Address::generate(&env), Address::generate(&env), Address::generate(&env)];
    let cid = env.register(Council, (vec![&env, m[0].clone(), m[1].clone(), m[2].clone()], 2u32));
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let policy = Policy { per_payment_cap: 1_000, daily_cap: 1_500, cash_buffer: 2_000 };
    let vid = env.register(
        Fisc,
        (cid.clone(), Address::generate(&env), T0 + 90 * DAY, Option::<Address>::None, sac.address(), policy),
    );
    StellarAssetClient::new(&env, &sac.address()).mint(&vid, &10_000);
    S { council: CouncilClient::new(&env, &cid), vault: FiscClient::new(&env, &vid), usdc: TokenClient::new(&env, &sac.address()), env, m }
}

fn withdraw(s: &S, to: &Address, amount: i128) -> Action {
    Action::Call(s.vault.address.clone(), Symbol::new(&s.env, "withdraw"), vec![&s.env, to.into_val(&s.env), amount.into_val(&s.env)])
}
fn memo(s: &S) -> String {
    String::from_str(&s.env, "pay the auditor")
}
fn err<T>(r: Result<T, Result<soroban_sdk::Error, soroban_sdk::InvokeError>>) -> Error {
    match r {
        Err(Ok(e)) => Error::try_from(e).expect("not a council error"),
        Err(Err(e)) => panic!("host error {e:?}"),
        Ok(_) => panic!("call succeeded but should have been refused"),
    }
}

#[test]
fn one_member_cannot_move_money_two_can() {
    let s = setup();
    let auditor = Address::generate(&s.env);
    let id = s.council.propose(&s.m[0], &withdraw(&s, &auditor, 500), &memo(&s), &DAY);
    assert_eq!(err(s.council.try_execute(&id)), Error::NotEnoughApprovals);
    assert_eq!(s.usdc.balance(&auditor), 0);
    s.council.approve(&s.m[0], &id); // approving twice adds nothing
    assert_eq!(err(s.council.try_execute(&id)), Error::NotEnoughApprovals);
    s.council.approve(&s.m[1], &id);
    s.council.execute(&id);
    assert_eq!(s.usdc.balance(&auditor), 500);
    assert_eq!(s.council.proposal(&id).status, Status::Executed);
    assert_eq!(err(s.council.try_execute(&id)), Error::NotOpen); // runs once
}

#[test]
fn outsiders_cannot_propose_or_vote() {
    let s = setup();
    let outsider = Address::generate(&s.env);
    assert_eq!(err(s.council.try_propose(&outsider, &withdraw(&s, &outsider, 1), &memo(&s), &DAY)), Error::NotMember);
    let id = s.council.propose(&s.m[0], &withdraw(&s, &outsider, 1), &memo(&s), &DAY);
    assert_eq!(err(s.council.try_approve(&outsider, &id)), Error::NotMember);
}

#[test]
fn the_vault_refuses_any_single_member_directly() {
    let s = setup();
    // The vault's owner is the council contract; a member's own signature is not it.
    s.env.set_auths(&[]);
    assert!(s.vault.try_withdraw(&s.m[0], &1).is_err());
}

#[test]
fn approvals_expire() {
    let s = setup();
    let to = Address::generate(&s.env);
    let id = s.council.propose(&s.m[0], &withdraw(&s, &to, 1), &memo(&s), &DAY);
    s.env.ledger().set_timestamp(T0 + DAY);
    assert_eq!(err(s.council.try_approve(&s.m[1], &id)), Error::Expired);
    assert_eq!(err(s.council.try_execute(&id)), Error::Expired);
    assert_eq!(err(s.council.try_propose(&s.m[0], &withdraw(&s, &to, 1), &memo(&s), &(31 * DAY))), Error::BadTtl);
}

#[test]
fn objections_reject_once_approval_is_impossible() {
    let s = setup();
    let to = Address::generate(&s.env);
    let id = s.council.propose(&s.m[0], &withdraw(&s, &to, 1), &memo(&s), &DAY);
    s.council.object(&s.m[1], &id);
    assert_eq!(s.council.proposal(&id).status, Status::Open); // 2 can still approve
    s.council.object(&s.m[2], &id);
    assert_eq!(s.council.proposal(&id).status, Status::Rejected);
    assert_eq!(err(s.council.try_approve(&s.m[0], &id)), Error::NotOpen);
    // the proposer can also change their mind: approving withdraws an objection
    let id2 = s.council.propose(&s.m[0], &withdraw(&s, &to, 1), &memo(&s), &DAY);
    s.council.object(&s.m[1], &id2);
    s.council.approve(&s.m[1], &id2);
    s.council.execute(&id2);
}

#[test]
fn council_changes_itself_only_by_its_own_vote() {
    let s = setup();
    let newbie = Address::generate(&s.env);
    let id = s.council.propose(&s.m[0], &Action::AddMember(newbie.clone()), &memo(&s), &DAY);
    s.council.approve(&s.m[2], &id);
    s.council.execute(&id);
    assert_eq!(s.council.members().len(), 4);
    let id = s.council.propose(&s.m[0], &Action::SetThreshold(3), &memo(&s), &DAY);
    s.council.approve(&s.m[1], &id);
    s.council.execute(&id);
    assert_eq!(s.council.threshold(), 3);
    // a threshold above the member count is refused
    let id = s.council.propose(&s.m[0], &Action::SetThreshold(5), &memo(&s), &DAY);
    s.council.approve(&s.m[1], &id);
    s.council.approve(&s.m[2], &id);
    assert_eq!(err(s.council.try_execute(&id)), Error::BadThreshold);
}

#[test]
fn a_removed_members_vote_stops_counting() {
    let s = setup();
    let to = Address::generate(&s.env);
    let pay = s.council.propose(&s.m[0], &withdraw(&s, &to, 1), &memo(&s), &DAY);
    s.council.approve(&s.m[1], &pay);
    let rm = s.council.propose(&s.m[1], &Action::RemoveMember(s.m[0].clone()), &memo(&s), &DAY);
    s.council.approve(&s.m[2], &rm);
    s.council.execute(&rm);
    // m0 proposed `pay`, but is gone: one live approval left, not enough
    assert_eq!(err(s.council.try_execute(&pay)), Error::NotEnoughApprovals);
}

#[test]
fn the_company_can_be_handed_to_a_new_owner() {
    let s = setup();
    s.env.mock_all_auths_allowing_non_root_auth(); // the buyer signs inside the council's call
    let buyer = Address::generate(&s.env);
    let action = Action::Call(s.vault.address.clone(), Symbol::new(&s.env, "set_owner"), vec![&s.env, buyer.into_val(&s.env)]);
    let id = s.council.propose(&s.m[0], &action, &String::from_str(&s.env, "sell the company to Buyer Ltd"), &DAY);
    s.council.approve(&s.m[1], &id);
    s.council.execute(&id); // the buyer's signature is needed too: set_owner asks the new owner
    assert_eq!(s.vault.owner(), buyer);
    // the council no longer controls the vault
    let id = s.council.propose(&s.m[0], &withdraw(&s, &s.m[0], 1), &memo(&s), &DAY);
    s.council.approve(&s.m[1], &id);
    s.env.set_auths(&[]);
    assert!(s.council.try_execute(&id).is_err());
}

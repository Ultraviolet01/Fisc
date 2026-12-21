#![no_std]
//! Fisc council: the company's owners as an on-chain approval contract.
//!
//! The council is the vault's owner. A member proposes an action, other
//! members approve or object on chain, and once enough have approved anyone
//! may execute it before it expires. Every vote is a recorded transaction.
//!
//! Actions are a call to another contract (approve a bill, withdraw, hand the
//! vault to a new owner) or a change to the council itself (add or remove a
//! member, change how many approvals are needed). The council changes itself
//! only through its own proposals.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, Address, Env, String, Symbol, Val, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotMember = 1,
    NoSuchProposal = 2,
    NotOpen = 3,
    Expired = 4,
    NotEnoughApprovals = 5,
    BadThreshold = 6,
    AlreadyMember = 7,
    TooManyMembers = 8,
    BadTtl = 9,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Action {
    /// Call `func(args)` on `target`, with the council as the caller.
    Call(Address, Symbol, Vec<Val>),
    AddMember(Address),
    RemoveMember(Address),
    SetThreshold(u32),
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Open = 0,
    Executed = 1,
    Rejected = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Proposal {
    pub id: u32,
    pub proposer: Address,
    pub action: Action,
    pub memo: String,
    pub expires: u64,
    pub approvals: Vec<Address>,
    pub objections: Vec<Address>,
    pub status: Status,
}

#[contracttype]
enum Key {
    Members,
    Threshold,
    Next,
    Proposal(u32),
}

const MAX_MEMBERS: u32 = 20;
const MAX_TTL: u64 = 30 * 24 * 3600;
const DAY_LEDGERS: u32 = 17_280;

fn members(env: &Env) -> Vec<Address> {
    env.storage().instance().get(&Key::Members).unwrap()
}
fn threshold(env: &Env) -> u32 {
    env.storage().instance().get(&Key::Threshold).unwrap()
}
fn require_member(env: &Env, who: &Address) {
    who.require_auth();
    if !members(env).contains(who) {
        panic_with_error!(env, Error::NotMember);
    }
}
fn check_threshold(env: &Env, t: u32, n: u32) {
    if t == 0 || t > n {
        panic_with_error!(env, Error::BadThreshold);
    }
}
fn load(env: &Env, id: u32) -> Proposal {
    env.storage().persistent().get(&Key::Proposal(id)).unwrap_or_else(|| panic_with_error!(env, Error::NoSuchProposal))
}
fn save(env: &Env, p: &Proposal) {
    let k = Key::Proposal(p.id);
    env.storage().persistent().set(&k, p);
    env.storage().persistent().extend_ttl(&k, 30 * DAY_LEDGERS, 60 * DAY_LEDGERS);
    env.storage().instance().extend_ttl(30 * DAY_LEDGERS, 60 * DAY_LEDGERS);
}
fn open(env: &Env, p: &Proposal) {
    if p.status != Status::Open {
        panic_with_error!(env, Error::NotOpen);
    }
    if env.ledger().timestamp() >= p.expires {
        panic_with_error!(env, Error::Expired);
    }
}
/// Votes of people who are still members (a removed member's vote stops counting).
fn count(env: &Env, v: &Vec<Address>) -> u32 {
    let m = members(env);
    v.iter().filter(|a| m.contains(a)).count() as u32
}

#[contract]
pub struct Council;

#[contractimpl]
impl Council {
    pub fn __constructor(env: Env, members: Vec<Address>, threshold: u32) {
        if members.len() > MAX_MEMBERS {
            panic_with_error!(&env, Error::TooManyMembers);
        }
        check_threshold(&env, threshold, members.len());
        env.storage().instance().set(&Key::Members, &members);
        env.storage().instance().set(&Key::Threshold, &threshold);
        env.storage().instance().set(&Key::Next, &1u32);
    }

    /// A member proposes an action; their own approval is counted. Returns its id.
    pub fn propose(env: Env, proposer: Address, action: Action, memo: String, ttl_secs: u64) -> u32 {
        require_member(&env, &proposer);
        if ttl_secs == 0 || ttl_secs > MAX_TTL {
            panic_with_error!(&env, Error::BadTtl);
        }
        let id: u32 = env.storage().instance().get(&Key::Next).unwrap();
        env.storage().instance().set(&Key::Next, &(id + 1));
        let p = Proposal {
            id,
            proposer: proposer.clone(),
            action,
            memo,
            expires: env.ledger().timestamp() + ttl_secs,
            approvals: Vec::from_array(&env, [proposer.clone()]),
            objections: Vec::new(&env),
            status: Status::Open,
        };
        save(&env, &p);
        env.events().publish((symbol_short!("proposed"), id), proposer);
        id
    }

    /// Approve; approving twice changes nothing. An approval withdraws an objection.
    pub fn approve(env: Env, member: Address, id: u32) {
        require_member(&env, &member);
        let mut p = load(&env, id);
        open(&env, &p);
        if let Some(i) = p.objections.first_index_of(&member) {
            p.objections.remove(i);
        }
        if !p.approvals.contains(&member) {
            p.approvals.push_back(member.clone());
        }
        save(&env, &p);
        env.events().publish((symbol_short!("approved"), id), member);
    }

    /// Object. When enough members object that approval can no longer be
    /// reached, the proposal closes as rejected.
    pub fn object(env: Env, member: Address, id: u32) {
        require_member(&env, &member);
        let mut p = load(&env, id);
        open(&env, &p);
        if let Some(i) = p.approvals.first_index_of(&member) {
            p.approvals.remove(i);
        }
        if !p.objections.contains(&member) {
            p.objections.push_back(member.clone());
        }
        if members(&env).len() - count(&env, &p.objections) < threshold(&env) {
            p.status = Status::Rejected;
        }
        save(&env, &p);
        env.events().publish((symbol_short!("objected"), id), member);
    }

    /// Run an approved proposal. Anyone may call it; it runs once.
    pub fn execute(env: Env, id: u32) -> Val {
        let mut p = load(&env, id);
        open(&env, &p);
        if count(&env, &p.approvals) < threshold(&env) {
            panic_with_error!(&env, Error::NotEnoughApprovals);
        }
        p.status = Status::Executed;
        save(&env, &p); // before the call, so it can never run twice
        let out: Val = match p.action.clone() {
            Action::Call(target, func, args) => env.invoke_contract::<Val>(&target, &func, args),
            Action::AddMember(a) => {
                let mut m = members(&env);
                if m.contains(&a) {
                    panic_with_error!(&env, Error::AlreadyMember);
                }
                if m.len() >= MAX_MEMBERS {
                    panic_with_error!(&env, Error::TooManyMembers);
                }
                m.push_back(a);
                env.storage().instance().set(&Key::Members, &m);
                ().into()
            }
            Action::RemoveMember(a) => {
                let mut m = members(&env);
                let i = m.first_index_of(&a).unwrap_or_else(|| panic_with_error!(&env, Error::NotMember));
                m.remove(i);
                check_threshold(&env, threshold(&env), m.len());
                env.storage().instance().set(&Key::Members, &m);
                ().into()
            }
            Action::SetThreshold(t) => {
                check_threshold(&env, t, members(&env).len());
                env.storage().instance().set(&Key::Threshold, &t);
                ().into()
            }
        };
        env.events().publish((symbol_short!("executed"), id), ());
        out
    }

    pub fn proposal(env: Env, id: u32) -> Proposal {
        load(&env, id)
    }
    pub fn members(env: Env) -> Vec<Address> {
        members(&env)
    }
    pub fn threshold(env: Env) -> u32 {
        threshold(&env)
    }
    pub fn next_id(env: Env) -> u32 {
        env.storage().instance().get(&Key::Next).unwrap()
    }
}

#[cfg(test)]
mod test;

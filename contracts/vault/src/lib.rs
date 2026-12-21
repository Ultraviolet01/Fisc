//! Fisc vault: a company treasury on Stellar that an AI agent can run
//! without being able to misuse it.
//!
//! The owner lists bills (payee, amount, schedule). The agent's key can only
//! name a bill by its id: it never chooses a payee or an amount. The vault
//! pays that bill's own payee that bill's own amount, and only when every
//! rule holds: not paused, bill due, payee approved and not blocked, inside the
//! per-payment cap, inside the rolling 24-hour budget, and leaving the cash
//! buffer untouched. Anything else can only become a proposal for the owner.
//!
//! A guardian key (the Telegram bot) can only make things stricter: pause,
//! block a payee, reject a proposal. It cannot unpause, approve or withdraw.
#![no_std]
#![allow(deprecated)]

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error,
    symbol_short, token, vec, Address, Env, IntoVal, String, Symbol, Vec,
};

/// How early before its due time a bill may be paid.
pub const LEAD_SECS: u64 = 3 * 24 * 60 * 60;
/// The window of the rolling daily budget.
pub const DAY_SECS: u64 = 24 * 60 * 60;
/// Cash the vault keeps liquid for bills due this soon, on top of the buffer.
pub const HORIZON_SECS: u64 = 14 * DAY_SECS;

/// What a yield destination must offer: the owner allowlists each one.
#[contractclient(name = "YieldClient")]
pub trait YieldTarget {
    /// Pull `amount` of the vault's token from `from` (who authorises it).
    fn deposit(env: Env, from: Address, amount: i128);
    /// Send `amount` back to `to` (who authorises it).
    fn withdraw(env: Env, to: Address, amount: i128);
    /// What `of` could withdraw now, interest included.
    fn balance(env: Env, of: Address) -> i128;
}
const TTL_BUMP: u32 = 535_000; // about 30 days of ledgers
const TTL_MIN: u32 = 100_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    Paused = 1,
    NoSuchBill = 2,
    BillInactive = 3,
    NotDue = 4,
    PayeeBlocked = 5,
    NewPayee = 6,
    OverPaymentCap = 7,
    OverDailyCap = 8,
    BelowCashBuffer = 9,
    NoSuchProposal = 10,
    ProposalClosed = 11,
    ProposalStale = 12,
    AlreadyProposed = 13,
    BadAmount = 14,
    BadPolicy = 15,
    InsufficientFunds = 16,
    NotOwnerOrGuardian = 17,
    AgentExpired = 18,
    TargetNotAllowed = 19,
    OverSpareCash = 20,
    NotOwnerOrAgent = 21,
}

/// What the vault would do with a bill right now if the agent asked it to pay.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Check {
    /// The agent may pay it alone.
    Ok = 0,
    Paused = 1,
    NoSuchBill = 2,
    BillInactive = 3,
    NotDue = 4,
    /// Refused outright: nobody can pay a blocked payee.
    PayeeBlocked = 5,
    /// The rest can only go to the owner as a proposal.
    NewPayee = 6,
    OverPaymentCap = 7,
    OverDailyCap = 8,
    BelowCashBuffer = 9,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    /// The largest single payment the agent may make alone.
    pub per_payment_cap: i128,
    /// The most the agent may pay alone in any 24 hours.
    pub daily_cap: i128,
    /// The balance no agent payment may dip below.
    pub cash_buffer: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Bill {
    pub id: u32,
    pub payee: Address,
    pub amount: i128,
    /// Seconds between payments; 0 means a one-off bill.
    pub period: u64,
    pub next_due: u64,
    pub memo: String,
    pub active: bool,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum PayeeStatus {
    Unknown = 0,
    Approved = 1,
    Blocked = 2,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum ProposalStatus {
    Open = 0,
    Approved = 1,
    Rejected = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Proposal {
    pub id: u32,
    pub bill_id: u32,
    /// The bill's payee, amount and due time when proposed. If the owner edits
    /// the bill afterwards, the proposal is stale and cannot be approved.
    pub payee: Address,
    pub amount: i128,
    pub due: u64,
    /// Why the agent did not pay alone, e.g. `lookalike`, `new_payee`.
    pub reason: Symbol,
    pub status: ProposalStatus,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Owner,
    Guardian,
    Agent,
    AgentExpires,
    Token,
    Targets,
    Policy,
    Paused,
    NextBill,
    NextProposal,
    Spends,
    Bill(u32),
    Payee(Address),
    Proposal(u32),
    /// The open proposal for a bill's current due date, if any.
    Pending(u32, u64),
}

#[contract]
pub struct Fisc;

fn inst(env: &Env) -> soroban_sdk::storage::Instance {
    env.storage().instance()
}

fn bump(env: &Env) {
    inst(env).extend_ttl(TTL_MIN, TTL_BUMP);
}

fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key, val: &V) {
    let p = env.storage().persistent();
    p.set(key, val);
    p.extend_ttl(key, TTL_MIN, TTL_BUMP);
}

/// The agent key's signature, and only while its session lasts.
fn require_agent(env: &Env) {
    inst(env).get::<_, Address>(&Key::Agent).unwrap().require_auth();
    require_agent_live(env);
}

/// The agent's key works only until it expires. Separate from the signature
/// check, because an address may be asked to authorise a call only once.
fn require_agent_live(env: &Env) {
    let expires: u64 = inst(env).get(&Key::AgentExpires).unwrap_or(u64::MAX);
    if env.ledger().timestamp() >= expires {
        panic_with_error!(env, Error::AgentExpired);
    }
}

fn targets(env: &Env) -> soroban_sdk::Map<Address, bool> {
    inst(env).get(&Key::Targets).unwrap_or(soroban_sdk::Map::new(env))
}

/// Bills that fall due within the horizon, which must stay liquid.
fn due_soon(env: &Env) -> i128 {
    let n: u32 = inst(env).get(&Key::NextBill).unwrap();
    let limit = env.ledger().timestamp() + HORIZON_SECS;
    let mut sum = 0i128;
    for i in 1..n {
        if let Some(b) = load_bill(env, i) {
            if b.active && b.next_due <= limit {
                sum += b.amount;
            }
        }
    }
    sum
}

/// Liquid cash above the buffer and the next 14 days of bills: the only cash that may be invested.
fn spare(env: &Env) -> i128 {
    let s = balance(env) - policy(env).cash_buffer - due_soon(env);
    if s > 0 { s } else { 0 }
}

fn owner(env: &Env) -> Address {
    inst(env).get(&Key::Owner).unwrap()
}

fn require_owner(env: &Env) {
    owner(env).require_auth();
}

fn require_owner_or_guardian(env: &Env, caller: &Address) {
    caller.require_auth();
    let g: Option<Address> = inst(env).get(&Key::Guardian);
    if *caller != owner(env) && Some(caller.clone()) != g {
        panic_with_error!(env, Error::NotOwnerOrGuardian);
    }
}

fn load_bill(env: &Env, id: u32) -> Option<Bill> {
    env.storage().persistent().get(&Key::Bill(id))
}

fn payee_status(env: &Env, a: &Address) -> PayeeStatus {
    env.storage()
        .persistent()
        .get(&Key::Payee(a.clone()))
        .unwrap_or(PayeeStatus::Unknown)
}

fn token(env: &Env) -> token::Client<'_> {
    token::Client::new(env, &inst(env).get::<_, Address>(&Key::Token).unwrap())
}

fn balance(env: &Env) -> i128 {
    token(env).balance(&env.current_contract_address())
}

fn policy(env: &Env) -> Policy {
    inst(env).get(&Key::Policy).unwrap()
}

fn check_policy(env: &Env, p: &Policy) {
    if p.per_payment_cap < 0 || p.daily_cap < 0 || p.cash_buffer < 0 {
        panic_with_error!(env, Error::BadPolicy);
    }
}

/// Agent spending inside the last 24 hours, with older entries dropped.
fn recent_spends(env: &Env) -> Vec<(u64, i128)> {
    let now = env.ledger().timestamp();
    let all: Vec<(u64, i128)> = inst(env).get(&Key::Spends).unwrap_or(Vec::new(env));
    let mut out = Vec::new(env);
    for (t, a) in all.iter() {
        if t + DAY_SECS > now {
            out.push_back((t, a));
        }
    }
    out
}

fn spent_today(env: &Env) -> i128 {
    recent_spends(env).iter().map(|(_, a)| a).sum()
}

fn evaluate(env: &Env, bill_id: u32) -> Check {
    if inst(env).get::<_, bool>(&Key::Paused).unwrap_or(false) {
        return Check::Paused;
    }
    let Some(b) = load_bill(env, bill_id) else {
        return Check::NoSuchBill;
    };
    if !b.active {
        return Check::BillInactive;
    }
    if env.ledger().timestamp() + LEAD_SECS < b.next_due {
        return Check::NotDue;
    }
    match payee_status(env, &b.payee) {
        PayeeStatus::Blocked => return Check::PayeeBlocked,
        PayeeStatus::Unknown => return Check::NewPayee,
        PayeeStatus::Approved => {}
    }
    let p = policy(env);
    if b.amount > p.per_payment_cap {
        return Check::OverPaymentCap;
    }
    if spent_today(env) + b.amount > p.daily_cap {
        return Check::OverDailyCap;
    }
    if balance(env) - b.amount < p.cash_buffer {
        return Check::BelowCashBuffer;
    }
    Check::Ok
}

fn check_to_error(c: Check) -> Error {
    match c {
        Check::Ok => unreachable!(),
        Check::Paused => Error::Paused,
        Check::NoSuchBill => Error::NoSuchBill,
        Check::BillInactive => Error::BillInactive,
        Check::NotDue => Error::NotDue,
        Check::PayeeBlocked => Error::PayeeBlocked,
        Check::NewPayee => Error::NewPayee,
        Check::OverPaymentCap => Error::OverPaymentCap,
        Check::OverDailyCap => Error::OverDailyCap,
        Check::BelowCashBuffer => Error::BelowCashBuffer,
    }
}

/// Send the bill's amount to its payee and move the bill to its next due date.
fn settle(env: &Env, mut b: Bill, by: Symbol) {
    if balance(env) < b.amount {
        panic_with_error!(env, Error::InsufficientFunds);
    }
    token(env).transfer(&env.current_contract_address(), &b.payee, &b.amount);
    let paid_due = b.next_due;
    if b.period == 0 {
        b.active = false;
    } else {
        b.next_due += b.period;
    }
    put(env, &Key::Bill(b.id), &b);
    env.events()
        .publish((symbol_short!("paid"), b.id, by), (b.payee.clone(), b.amount, paid_due));
}

#[contractimpl]
impl Fisc {
    pub fn __constructor(
        env: Env,
        owner: Address,
        agent: Address,
        agent_expires: u64,
        guardian: Option<Address>,
        token: Address,
        policy: Policy,
    ) {
        check_policy(&env, &policy);
        let s = inst(&env);
        s.set(&Key::Owner, &owner);
        s.set(&Key::Agent, &agent);
        s.set(&Key::AgentExpires, &agent_expires);
        if let Some(g) = guardian {
            s.set(&Key::Guardian, &g);
        }
        s.set(&Key::Token, &token);
        s.set(&Key::Policy, &policy);
        s.set(&Key::Paused, &false);
        s.set(&Key::NextBill, &1u32);
        s.set(&Key::NextProposal, &1u32);
        bump(&env);
    }

    // ---------------------------------------------------------------- agent

    /// The agent pays a listed bill. It names only the bill: the payee and
    /// amount come from the owner's listing.
    pub fn pay(env: Env, bill_id: u32) {
        require_agent(&env);
        bump(&env);
        let c = evaluate(&env, bill_id);
        if c != Check::Ok {
            panic_with_error!(&env, check_to_error(c));
        }
        let b = load_bill(&env, bill_id).unwrap();
        let mut spends = recent_spends(&env);
        spends.push_back((env.ledger().timestamp(), b.amount));
        inst(&env).set(&Key::Spends, &spends);
        settle(&env, b, symbol_short!("agent"));
    }

    /// The agent hands a due bill to the owner instead of paying it, e.g. a
    /// new or lookalike payee, an amount spike, or a broken limit. One open
    /// proposal per bill per due date, so a stolen key cannot flood the owner.
    pub fn propose(env: Env, bill_id: u32, reason: Symbol) -> u32 {
        require_agent(&env);
        bump(&env);
        match evaluate(&env, bill_id) {
            c @ (Check::Paused
            | Check::NoSuchBill
            | Check::BillInactive
            | Check::NotDue
            | Check::PayeeBlocked) => panic_with_error!(&env, check_to_error(c)),
            _ => {}
        }
        let b = load_bill(&env, bill_id).unwrap();
        let pending = Key::Pending(bill_id, b.next_due);
        if let Some(pid) = env.storage().persistent().get::<_, u32>(&pending) {
            let p: Proposal = env.storage().persistent().get(&Key::Proposal(pid)).unwrap();
            if p.status == ProposalStatus::Open {
                panic_with_error!(&env, Error::AlreadyProposed);
            }
        }
        let id: u32 = inst(&env).get(&Key::NextProposal).unwrap();
        inst(&env).set(&Key::NextProposal, &(id + 1));
        let p = Proposal {
            id,
            bill_id,
            payee: b.payee.clone(),
            amount: b.amount,
            due: b.next_due,
            reason: reason.clone(),
            status: ProposalStatus::Open,
        };
        put(&env, &Key::Proposal(id), &p);
        put(&env, &pending, &id);
        env.events()
            .publish((symbol_short!("proposed"), id, bill_id), (b.payee, b.amount, reason));
        id
    }

    // ---------------------------------------------------------------- owner

    pub fn add_bill(
        env: Env,
        payee: Address,
        amount: i128,
        period: u64,
        first_due: u64,
        memo: String,
    ) -> u32 {
        require_owner(&env);
        bump(&env);
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        let id: u32 = inst(&env).get(&Key::NextBill).unwrap();
        inst(&env).set(&Key::NextBill, &(id + 1));
        let b = Bill { id, payee: payee.clone(), amount, period, next_due: first_due, memo, active: true };
        put(&env, &Key::Bill(id), &b);
        env.events().publish((symbol_short!("bill"), id), (payee, amount, first_due));
        id
    }

    /// Change a bill. Any open proposal for it goes stale.
    pub fn update_bill(env: Env, bill_id: u32, payee: Address, amount: i128, period: u64, next_due: u64) {
        require_owner(&env);
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        let mut b = load_bill(&env, bill_id).unwrap_or_else(|| panic_with_error!(&env, Error::NoSuchBill));
        b.payee = payee;
        b.amount = amount;
        b.period = period;
        b.next_due = next_due;
        b.active = true;
        put(&env, &Key::Bill(bill_id), &b);
        env.events().publish((symbol_short!("billupd"), bill_id), (b.payee, amount, next_due));
    }

    pub fn remove_bill(env: Env, bill_id: u32) {
        require_owner(&env);
        let mut b = load_bill(&env, bill_id).unwrap_or_else(|| panic_with_error!(&env, Error::NoSuchBill));
        b.active = false;
        put(&env, &Key::Bill(bill_id), &b);
        env.events().publish((symbol_short!("billdel"), bill_id), ());
    }

    /// Approve, forget or block a payee. Only the owner can loosen.
    pub fn set_payee(env: Env, payee: Address, status: PayeeStatus) {
        require_owner(&env);
        put(&env, &Key::Payee(payee.clone()), &status);
        env.events().publish((symbol_short!("payee"), payee), status);
    }

    pub fn set_policy(env: Env, policy: Policy) {
        require_owner(&env);
        check_policy(&env, &policy);
        inst(&env).set(&Key::Policy, &policy);
        env.events().publish((symbol_short!("policy"),), policy);
    }

    /// Give the agent a key for a session; it stops working at `expires`.
    pub fn set_agent(env: Env, agent: Address, expires: u64) {
        require_owner(&env);
        inst(&env).set(&Key::Agent, &agent);
        inst(&env).set(&Key::AgentExpires, &expires);
        env.events().publish((symbol_short!("agent"),), (agent, expires));
    }

    /// Allow or forbid a yield destination for idle cash.
    pub fn set_target(env: Env, target: Address, allowed: bool) {
        require_owner(&env);
        let mut t = targets(&env);
        t.set(target.clone(), allowed);
        inst(&env).set(&Key::Targets, &t);
        env.events().publish((symbol_short!("target"), target), allowed);
    }

    // --------------------------------------------------------- idle cash

    /// The agent moves spare cash (above the buffer and the next 14 days of
    /// bills) into a destination the owner allowed. Nothing else is possible.
    pub fn invest(env: Env, target: Address, amount: i128) {
        require_agent(&env);
        bump(&env);
        if inst(&env).get::<_, bool>(&Key::Paused).unwrap_or(false) {
            panic_with_error!(&env, Error::Paused);
        }
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        if !targets(&env).get(target.clone()).unwrap_or(false) {
            panic_with_error!(&env, Error::TargetNotAllowed);
        }
        if amount > spare(&env) {
            panic_with_error!(&env, Error::OverSpareCash);
        }
        let me = env.current_contract_address();
        let tok: Address = inst(&env).get(&Key::Token).unwrap();
        // Authorise exactly one token transfer, from the vault to the target, for this amount.
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: tok,
                    fn_name: Symbol::new(&env, "transfer"),
                    args: (me.clone(), target.clone(), amount).into_val(&env),
                },
                sub_invocations: Vec::new(&env),
            }),
        ]);
        YieldClient::new(&env, &target).deposit(&me, &amount);
        env.events().publish((symbol_short!("invest"), target), amount);
    }

    /// Bring cash back from a destination: the agent before bills fall due,
    /// or the owner at any time. Only ever moves money back into the vault.
    pub fn recall(env: Env, caller: Address, target: Address, amount: i128) {
        caller.require_auth();
        if caller == inst(&env).get::<_, Address>(&Key::Agent).unwrap() {
            require_agent_live(&env);
        } else if caller != owner(&env) {
            panic_with_error!(&env, Error::NotOwnerOrAgent);
        }
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        let me = env.current_contract_address();
        let before = balance(&env);
        YieldClient::new(&env, &target).withdraw(&me, &amount);
        if balance(&env) - before != amount {
            panic!("the target did not return the funds");
        }
        env.events().publish((symbol_short!("recall"), target), amount);
    }

    pub fn set_guardian(env: Env, guardian: Option<Address>) {
        require_owner(&env);
        match &guardian {
            Some(g) => inst(&env).set(&Key::Guardian, g),
            None => inst(&env).remove(&Key::Guardian),
        }
        env.events().publish((symbol_short!("guardian"),), guardian);
    }

    pub fn set_owner(env: Env, new_owner: Address) {
        require_owner(&env);
        new_owner.require_auth();
        inst(&env).set(&Key::Owner, &new_owner);
        env.events().publish((symbol_short!("owner"),), new_owner);
    }

    pub fn unpause(env: Env) {
        require_owner(&env);
        inst(&env).set(&Key::Paused, &false);
        env.events().publish((symbol_short!("unpause"),), ());
    }

    pub fn withdraw(env: Env, to: Address, amount: i128) {
        require_owner(&env);
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        token(&env).transfer(&env.current_contract_address(), &to, &amount);
        env.events().publish((symbol_short!("withdraw"), to), amount);
    }

    /// The owner pays a proposed bill. Caps and the buffer are the owner's to
    /// override; a blocked payee, a pause or a bill edited since are not.
    pub fn approve(env: Env, proposal_id: u32) {
        require_owner(&env);
        bump(&env);
        if inst(&env).get::<_, bool>(&Key::Paused).unwrap_or(false) {
            panic_with_error!(&env, Error::Paused);
        }
        let mut p: Proposal = env
            .storage()
            .persistent()
            .get(&Key::Proposal(proposal_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::NoSuchProposal));
        if p.status != ProposalStatus::Open {
            panic_with_error!(&env, Error::ProposalClosed);
        }
        let b = load_bill(&env, p.bill_id).unwrap();
        if !b.active || b.payee != p.payee || b.amount != p.amount || b.next_due != p.due {
            panic_with_error!(&env, Error::ProposalStale);
        }
        if payee_status(&env, &b.payee) == PayeeStatus::Blocked {
            panic_with_error!(&env, Error::PayeeBlocked);
        }
        p.status = ProposalStatus::Approved;
        put(&env, &Key::Proposal(proposal_id), &p);
        settle(&env, b, symbol_short!("owner"));
    }

    // ------------------------------------------------- owner or guardian

    pub fn pause(env: Env, caller: Address) {
        require_owner_or_guardian(&env, &caller);
        inst(&env).set(&Key::Paused, &true);
        env.events().publish((symbol_short!("pause"), caller), ());
    }

    pub fn block_payee(env: Env, caller: Address, payee: Address) {
        require_owner_or_guardian(&env, &caller);
        put(&env, &Key::Payee(payee.clone()), &PayeeStatus::Blocked);
        env.events().publish((symbol_short!("payee"), payee), PayeeStatus::Blocked);
    }

    pub fn reject(env: Env, caller: Address, proposal_id: u32) {
        require_owner_or_guardian(&env, &caller);
        let mut p: Proposal = env
            .storage()
            .persistent()
            .get(&Key::Proposal(proposal_id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::NoSuchProposal));
        if p.status != ProposalStatus::Open {
            panic_with_error!(&env, Error::ProposalClosed);
        }
        p.status = ProposalStatus::Rejected;
        put(&env, &Key::Proposal(proposal_id), &p);
        // A rejection settles that due date, as a payment would: a recurring bill
        // moves to its next due date and a one-off bill closes. So the agent cannot
        // raise the same payment again, and a stolen key cannot nag the owners with it.
        // If the owner edited the bill since, the proposal was stale and the bill stays.
        if let Some(mut b) = load_bill(&env, p.bill_id) {
            if b.active && b.next_due == p.due && b.payee == p.payee && b.amount == p.amount {
                if b.period == 0 {
                    b.active = false;
                } else {
                    b.next_due += b.period;
                }
                put(&env, &Key::Bill(b.id), &b);
            }
        }
        env.events().publish((symbol_short!("rejected"), proposal_id), caller);
    }

    // ---------------------------------------------------------------- views

    pub fn check(env: Env, bill_id: u32) -> Check {
        evaluate(&env, bill_id)
    }

    pub fn bill(env: Env, bill_id: u32) -> Option<Bill> {
        load_bill(&env, bill_id)
    }

    pub fn bills(env: Env) -> Vec<Bill> {
        let n: u32 = inst(&env).get(&Key::NextBill).unwrap();
        let mut out = Vec::new(&env);
        for i in 1..n {
            if let Some(b) = load_bill(&env, i) {
                out.push_back(b);
            }
        }
        out
    }

    pub fn proposal(env: Env, proposal_id: u32) -> Option<Proposal> {
        env.storage().persistent().get(&Key::Proposal(proposal_id))
    }

    pub fn proposals(env: Env) -> Vec<Proposal> {
        let n: u32 = inst(&env).get(&Key::NextProposal).unwrap();
        let mut out = Vec::new(&env);
        for i in 1..n {
            if let Some(p) = env.storage().persistent().get(&Key::Proposal(i)) {
                out.push_back(p);
            }
        }
        out
    }

    pub fn payee(env: Env, payee: Address) -> PayeeStatus {
        payee_status(&env, &payee)
    }

    pub fn policy(env: Env) -> Policy {
        policy(&env)
    }

    pub fn agent_expires(env: Env) -> u64 {
        inst(&env).get(&Key::AgentExpires).unwrap_or(u64::MAX)
    }

    /// Cash that may be invested now.
    pub fn spare(env: Env) -> i128 {
        spare(&env)
    }

    /// Bills due within 14 days, kept liquid.
    pub fn due_soon(env: Env) -> i128 {
        due_soon(&env)
    }

    /// Each allowed destination and what the vault holds there now.
    pub fn positions(env: Env) -> Vec<(Address, i128)> {
        let me = env.current_contract_address();
        let mut out = Vec::new(&env);
        for (t, ok) in targets(&env).iter() {
            if ok {
                out.push_back((t.clone(), YieldClient::new(&env, &t).balance(&me)));
            }
        }
        out
    }

    pub fn spent_today(env: Env) -> i128 {
        spent_today(&env)
    }

    pub fn balance(env: Env) -> i128 {
        balance(&env)
    }

    pub fn paused(env: Env) -> bool {
        inst(&env).get(&Key::Paused).unwrap_or(false)
    }

    pub fn owner(env: Env) -> Address {
        owner(&env)
    }

    pub fn agent(env: Env) -> Address {
        inst(&env).get(&Key::Agent).unwrap()
    }

    pub fn guardian(env: Env) -> Option<Address> {
        inst(&env).get(&Key::Guardian)
    }

    pub fn token(env: Env) -> Address {
        inst(&env).get(&Key::Token).unwrap()
    }
}

#[cfg(test)]
mod test;

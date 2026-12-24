//! Property tests: random sequences of everything anyone can ask of a vault, against a model.
//!
//! proptest makes sequences of deposits, bills, payments, proposals, loans, recalls and governance
//! changes (new owner, agent, guardian, limits, payees, pause), called by the right person, by the
//! wrong one, and by someone naming another person as the caller. Only that caller's signature is
//! given, so authorisation is checked for real. `Model` is a second, separate statement of the
//! rules. After every call:
//!
//!   - the vault accepted it exactly when the model says it should (nothing slips through, and
//!     nothing legitimate is refused);
//!   - every balance, role, limit and bill verdict matches the model, so a refused call changed nothing;
//!   - no money appeared or vanished.
//!
//! A failure is shrunk to the shortest sequence that still fails. Set PROPTEST_CASES for more cases.
extern crate std;

use super::*;
use crate::testutils::{gate, proof, MockPricesClient, LAG};
use proptest::prelude::*;
use soroban_sdk::testutils::{Address as _, EnvTestConfig, Ledger, MockAuth, MockAuthInvoke};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{IntoVal, Val};
use std::{boxed::Box, format, vec::Vec as V};

const T0: u64 = 1_800_000_000;
const HOUR: u64 = 3_600;
const DAY: u64 = 24 * HOUR;

/// Who signs: the person whose job it is, one of five people, or (for calls that name their
/// caller) someone else pretending to be the right person.
#[derive(Clone, Copy, Debug)]
enum By { Right, Person(usize), Forged(usize) }

#[derive(Clone, Copy, Debug)]
enum Op {
    Deposit(i128),
    Wait(u64),
    AddBill { by: By, payee: usize, amount: i128, days: u64, due_hours: i64 },
    UpdateBill { by: By, bill: usize, payee: usize, amount: i128, days: u64, due_hours: i64 },
    RemoveBill { by: By, bill: usize },
    Pay { by: By, bill: usize },
    Propose { by: By, bill: usize },
    Approve { by: By, proposal: usize },
    Reject { by: By, proposal: usize },
    ProposeInvest { by: By, percent: i128 },
    ApproveInvest { by: By, back: usize },
    RejectInvest { by: By, back: usize },
    Recall { by: By, percent: i128 },
    Withdraw { by: By, amount: i128 },
    SetPayee { by: By, payee: usize, status: u32 },
    BlockPayee { by: By, payee: usize },
    SetPolicy { by: By, per: i128, day: i128, buffer: i128 },
    SetTarget { by: By, allowed: bool },
    SetAgent { by: By, agent: usize, days: u64 },
    SetGuardian { by: By, guardian: Option<usize> },
    SetOwner { by: By, owner: usize, accepts: bool },
    Pause { by: By },
    Unpause { by: By },
}

fn by() -> impl Strategy<Value = By> {
    prop_oneof![10 => Just(By::Right), 2 => (0usize..5).prop_map(By::Person), 1 => (0usize..5).prop_map(By::Forged)]
}
/// Whole hours, as due dates are, and a second either side: so sequences land exactly on the edges
/// of the 24-hour window, the 3-day lead, the 14-day horizon and the 2-hour approval.
fn wait() -> impl Strategy<Value = u64> {
    let hours = prop_oneof![4 => 1u64..40, 2 => Just(24), 1 => Just(2), 1 => 40u64..480];
    (hours, prop_oneof![4 => Just(0i64), 1 => Just(-1), 1 => Just(1)]).prop_map(|(h, s)| (h * HOUR).saturating_add_signed(s))
}
fn op() -> impl Strategy<Value = Op> {
    let amount = || prop_oneof![4 => 1i128..400, 1 => 400i128..1_400];
    let days = || prop_oneof![1 => Just(0u64), 2 => 5u64..30, 1 => 1u64..5];
    let due = || prop_oneof![4 => -20i64..72, 1 => -96i64..400];
    let any = || 0usize..256;
    // Three groups, weighted by the sum of their parts: proptest's macro takes ten choices at most here.
    prop_oneof![
        44 => prop_oneof![
            5 => (1i128..5_000).prop_map(Op::Deposit),
            5 => wait().prop_map(Op::Wait),
            7 => (by(), 0usize..3, amount(), days(), due()).prop_map(|(by, payee, amount, days, due_hours)| Op::AddBill { by, payee, amount, days, due_hours }),
            2 => (by(), any(), 0usize..3, 0i128..1_400, days(), due()).prop_map(|(by, bill, payee, amount, days, due_hours)| Op::UpdateBill { by, bill, payee, amount, days, due_hours }),
            1 => (by(), any()).prop_map(|(by, bill)| Op::RemoveBill { by, bill }),
            12 => (by(), any()).prop_map(|(by, bill)| Op::Pay { by, bill }),
            5 => (by(), any()).prop_map(|(by, bill)| Op::Propose { by, bill }),
            7 => (by(), any()).prop_map(|(by, proposal)| Op::Approve { by, proposal }),
        ],
        32 => prop_oneof![
            2 => (by(), any()).prop_map(|(by, proposal)| Op::Reject { by, proposal }),
            6 => (by(), prop_oneof![5 => 1i128..=100, 1 => 100i128..125]).prop_map(|(by, percent)| Op::ProposeInvest { by, percent }),
            7 => (by(), prop_oneof![5 => Just(0usize), 1 => 1usize..3]).prop_map(|(by, back)| Op::ApproveInvest { by, back }),
            3 => (by(), prop_oneof![3 => Just(0usize), 1 => 1usize..3]).prop_map(|(by, back)| Op::RejectInvest { by, back }),
            6 => (by(), prop_oneof![5 => 1i128..=100, 1 => 0i128..125]).prop_map(|(by, percent)| Op::Recall { by, percent }),
            2 => (by(), prop_oneof![3 => 1i128..1_500, 1 => 0i128..20_000]).prop_map(|(by, amount)| Op::Withdraw { by, amount }),
            4 => (by(), 0usize..3, prop_oneof![6 => Just(1u32), 1 => 0u32..3]).prop_map(|(by, payee, status)| Op::SetPayee { by, payee, status }),
            2 => (by(), 0usize..3).prop_map(|(by, payee)| Op::BlockPayee { by, payee }),
        ],
        11 => prop_oneof![
            2 => (by(), prop_oneof![5 => 300i128..1_500, 1 => -50i128..300], prop_oneof![5 => 1_000i128..4_000, 1 => 0i128..1_000], 0i128..3_000).prop_map(|(by, per, day, buffer)| Op::SetPolicy { by, per, day, buffer }),
            2 => (by(), prop::bool::weighted(0.9)).prop_map(|(by, allowed)| Op::SetTarget { by, allowed }),
            1 => (by(), 0usize..5, prop_oneof![5 => 30u64..90, 1 => 0u64..3]).prop_map(|(by, agent, days)| Op::SetAgent { by, agent, days }),
            1 => (by(), prop::option::of(0usize..5)).prop_map(|(by, guardian)| Op::SetGuardian { by, guardian }),
            1 => (by(), 0usize..5, prop::bool::weighted(0.7)).prop_map(|(by, owner, accepts)| Op::SetOwner { by, owner, accepts }),
            1 => by().prop_map(|by| Op::Pause { by }),
            3 => by().prop_map(|by| Op::Unpause { by }),
        ],
    ]
}

// --------------------------------------------------------------- the model

#[derive(Clone, Debug)]
struct MBill { payee: usize, amount: i128, period: u64, due: u64, active: bool }
#[derive(Clone, Debug)]
struct MProp { bill: usize, payee: usize, amount: i128, due: u64, open: bool }
#[derive(Clone, Debug)]
struct MInvest { amount: i128, at: u64, open: bool }

/// The vault's rules, written out a second time from the documentation.
#[derive(Clone, Debug)]
struct Model {
    now: u64,
    owner: usize,
    agent: usize,
    agent_until: u64,
    guardian: Option<usize>,
    paused: bool,
    per: i128,
    day: i128,
    buffer: i128,
    status: [u32; 3], // 0 unknown, 1 approved, 2 blocked
    bills: V<MBill>,
    props: V<MProp>,
    invests: V<MInvest>,
    waiting: Option<usize>,
    proofs: V<(u64, i128)>,
    target: Option<bool>, // never named, forbidden, allowed
    spends: V<(u64, i128)>,
    cash: i128,
    lent: i128,
    paid: [i128; 3],
    withdrawn: i128,
    put_in: i128,
}

impl Model {
    fn agent_ok(&self, who: usize) -> bool { who == self.agent && self.now < self.agent_until }
    fn stricter_ok(&self, who: usize) -> bool { who == self.owner || Some(who) == self.guardian }
    fn spent(&self) -> i128 { self.spends.iter().filter(|(t, _)| self.now - t < DAY).map(|(_, a)| a).sum() }
    fn verdict(&self, id: usize) -> Check {
        let Some(b) = self.bills.get(id) else { return if self.paused { Check::Paused } else { Check::NoSuchBill } };
        if self.paused { return Check::Paused }
        if !b.active { return Check::BillInactive }
        if b.due > self.now + 3 * DAY { return Check::NotDue }
        if self.status[b.payee] == 2 { return Check::PayeeBlocked }
        if self.status[b.payee] == 0 { return Check::NewPayee }
        if b.period > 0 && self.now >= b.due + b.period { return Check::Arrears }
        if b.amount > self.per { return Check::OverPaymentCap }
        if self.spent() + b.amount > self.day { return Check::OverDailyCap }
        if self.cash - b.amount < self.buffer { return Check::BelowCashBuffer }
        Check::Ok
    }
    /// Cash above the buffer and every installment due in the next 14 days.
    fn spare(&self) -> i128 {
        let end = self.now + 14 * DAY;
        let mut due = 0;
        for b in self.bills.iter().filter(|b| b.active) {
            let mut t = b.due;
            while t <= end {
                due += b.amount;
                if b.period == 0 { break }
                t += b.period;
            }
        }
        (self.cash - self.buffer - due).max(0)
    }
    fn settle(&mut self, id: usize) {
        let b = &mut self.bills[id];
        self.cash -= b.amount;
        self.paid[b.payee] += b.amount;
        if b.period == 0 { b.active = false } else { b.due += b.period }
    }
    fn active(&self) -> usize { self.bills.iter().filter(|b| b.active).count() }
}

// ----------------------------------------------------------- the real vault

struct World {
    env: Env,
    vault: FiscClient<'static>,
    usdc: TokenClient<'static>,
    savings: fisc_savings::SavingsClient<'static>,
    prices: MockPricesClient<'static>,
    people: [Address; 5],
    payees: [Address; 3],
    bank: Address,
}

fn world() -> (World, Model) {
    let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
    env.ledger().set_timestamp(T0);
    let people: [Address; 5] = core::array::from_fn(|_| Address::generate(&env)); // owner, agent, guardian, two outsiders
    let payees: [Address; 3] = core::array::from_fn(|_| Address::generate(&env));
    let token = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
    let policy = Policy { per_payment_cap: 1_000, daily_cap: 1_500, cash_buffer: 2_000 };
    let id = env.register(Fisc, (people[0].clone(), people[1].clone(), T0 + 90 * DAY, Some(people[2].clone()), token.clone(), policy));
    let vault = FiscClient::new(&env, &id);
    StellarAssetClient::new(&env, &token).mock_all_auths().mint(&id, &10_000);
    let owner = vault.mock_all_auths();
    owner.set_payee(&payees[0], &PayeeStatus::Approved);
    owner.set_payee(&payees[2], &PayeeStatus::Blocked);
    let prices = gate(&env, &owner);
    let prices = MockPricesClient::new(&env, &prices.address);
    let savings = fisc_savings::SavingsClient::new(&env, &env.register(fisc_savings::Savings, (token.clone(), 0u32)));
    let w = World { vault: FiscClient::new(&env, &id), usdc: TokenClient::new(&env, &token), savings, prices, people, payees, bank: Address::generate(&env), env: env.clone() };
    let m = Model {
        now: T0, owner: 0, agent: 1, agent_until: T0 + 90 * DAY, guardian: Some(2), paused: false, per: 1_000, day: 1_500, buffer: 2_000, status: [1, 0, 2],
        bills: V::new(), props: V::new(), invests: V::new(), waiting: None, proofs: V::new(), target: None, spends: V::new(),
        cash: 10_000, lent: 0, paid: [0; 3], withdrawn: 0, put_in: 10_000,
    };
    (w, m)
}

/// Call the vault with exactly these people's signatures. True if it accepted.
macro_rules! call {
    ($w:expr, [$($signer:expr),*], $try:ident($($arg:expr),*)) => {{
        let args: Vec<Val> = vec![&$w.env, $($arg.into_val(&$w.env)),*];
        let fn_name = stringify!($try).trim_start_matches("try_");
        let invoke = MockAuthInvoke { contract: &$w.vault.address, fn_name, args, sub_invokes: &[] };
        let auths = [$(MockAuth { address: &$w.people[$signer], invoke: &invoke }),*];
        $w.vault.mock_auths(&auths).$try($(&$arg),*).is_ok()
    }};
}

/// Any item, or one past the end.
fn pick(i: usize, len: usize) -> usize { i % (len + 1) }
/// Three times in four one that is still open (when there is one); otherwise any.
fn pick_open(i: usize, open: impl Iterator<Item = bool>) -> usize {
    let all: V<bool> = open.collect();
    let live: V<usize> = (0..all.len()).filter(|n| all[*n]).collect();
    if i % 4 != 0 && !live.is_empty() { live[i / 4 % live.len()] } else { pick(i / 4, all.len()) }
}

/// Run one operation on both. Returns whether the vault accepted it and whether it should have.
fn step(w: &World, m: &mut Model, op: Op) -> (bool, bool) {
    // (who signs, who the call names as its caller)
    let who = |by: By, right: usize| match by { By::Right => (right, right), By::Person(p) => (p, p), By::Forged(p) => (p, right) };
    let id = |i: usize| i as u32 + 1;
    let at = |now: u64, hours: i64| (now as i64 + hours * HOUR as i64) as u64;
    let status = |s: u32| [PayeeStatus::Unknown, PayeeStatus::Approved, PayeeStatus::Blocked][s as usize];
    let memo = String::from_str(&w.env, "bill");
    match op {
        Op::Deposit(a) => {
            StellarAssetClient::new(&w.env, &w.usdc.address).mock_all_auths().mint(&w.vault.address, &a);
            m.cash += a;
            m.put_in += a;
            (true, true)
        }
        Op::Wait(s) => {
            m.now += s;
            w.env.ledger().set_timestamp(m.now);
            (true, true)
        }
        Op::AddBill { by, payee, amount, days, due_hours } => {
            let (s, _) = who(by, m.owner);
            let due = at(m.now, due_hours);
            let ok = call!(w, [s], try_add_bill(w.payees[payee], amount, (days * DAY), due, memo));
            let want = s == m.owner && amount > 0 && m.active() < 50;
            if want { m.bills.push(MBill { payee, amount, period: days * DAY, due, active: true }); }
            (ok, want)
        }
        Op::UpdateBill { by, bill, payee, amount, days, due_hours } => {
            let (s, _) = who(by, m.owner);
            let (i, due) = (pick(bill, m.bills.len()), at(m.now, due_hours));
            let ok = call!(w, [s], try_update_bill(id(i), w.payees[payee], amount, (days * DAY), due));
            let want = s == m.owner && amount > 0 && i < m.bills.len() && (m.bills[i].active || m.active() < 50);
            if want { m.bills[i] = MBill { payee, amount, period: days * DAY, due, active: true }; }
            (ok, want)
        }
        Op::RemoveBill { by, bill } => {
            let (s, _) = who(by, m.owner);
            let i = pick(bill, m.bills.len());
            let ok = call!(w, [s], try_remove_bill(id(i)));
            let want = s == m.owner && i < m.bills.len();
            if want { m.bills[i].active = false; }
            (ok, want)
        }
        Op::Pay { by, bill } => {
            let (s, _) = who(by, m.agent);
            let i = pick_open(bill, m.bills.iter().map(|b| b.active));
            let ok = call!(w, [s], try_pay(id(i)));
            let want = m.agent_ok(s) && m.verdict(i) == Check::Ok;
            if want {
                m.spends.push((m.now, m.bills[i].amount));
                m.settle(i);
            }
            (ok, want)
        }
        Op::Propose { by, bill } => {
            let (s, _) = who(by, m.agent);
            let i = pick_open(bill, m.bills.iter().map(|b| b.active));
            let ok = call!(w, [s], try_propose(id(i), symbol_short!("check")));
            let listed = !matches!(m.verdict(i), Check::Paused | Check::NoSuchBill | Check::BillInactive | Check::NotDue | Check::PayeeBlocked);
            let want = m.agent_ok(s) && listed && !m.props.iter().any(|p| p.open && p.bill == i && p.due == m.bills[i].due) && m.props.iter().filter(|p| p.open).count() < 50;
            if want { let b = &m.bills[i]; m.props.push(MProp { bill: i, payee: b.payee, amount: b.amount, due: b.due, open: true }); }
            (ok, want)
        }
        Op::Approve { by, proposal } => {
            let (s, _) = who(by, m.owner);
            let i = pick_open(proposal, m.props.iter().map(|p| p.open));
            let ok = call!(w, [s], try_approve(id(i)));
            let want = s == m.owner && !m.paused && m.props.get(i).is_some_and(|p| {
                let b = &m.bills[p.bill];
                p.open && b.active && (b.payee, b.amount, b.due) == (p.payee, p.amount, p.due) && m.status[b.payee] != 2 && m.cash >= b.amount
            });
            if want {
                m.props[i].open = false;
                m.settle(m.props[i].bill);
            }
            (ok, want)
        }
        Op::Reject { by, proposal } => {
            let (s, named) = who(by, m.guardian.unwrap_or(m.owner));
            let i = pick_open(proposal, m.props.iter().map(|p| p.open));
            let ok = call!(w, [s], try_reject(w.people[named], id(i)));
            let want = s == named && m.stricter_ok(s) && m.props.get(i).is_some_and(|p| p.open);
            if want {
                m.props[i].open = false;
                let p = m.props[i].clone();
                let b = &mut m.bills[p.bill];
                // Rejecting settles that due date, unless the owner has edited the bill since.
                if b.active && (b.payee, b.amount, b.due) == (p.payee, p.amount, p.due) {
                    if b.period == 0 { b.active = false } else { b.due += b.period }
                }
            }
            (ok, want)
        }
        Op::ProposeInvest { by, percent } => {
            let (s, _) = who(by, m.agent);
            let n = LAG + MIN_RETURNS;
            let mut window = Vec::new(&w.env);
            for i in 0..n { window.push_back(Point { ts: m.now - (n - 1 - i) as u64 * 300, price: 10_000_000_000_000 }); }
            w.prices.set(&window);
            let (spare, amount) = (m.spare(), m.spare() * percent / 100);
            let seal = proof(&w.env, &w.vault, amount, 0);
            let ok = call!(w, [s], try_propose_invest(w.savings.address, amount, 0i128, seal));
            let busy = m.waiting.is_some_and(|i| m.now < m.invests[i].at + 2 * HOUR);
            let want = m.agent_ok(s) && !busy && !m.paused && amount > 0 && amount <= spare && m.target == Some(true) && !m.proofs.contains(&(m.now, amount));
            if want {
                m.proofs.push((m.now, amount));
                m.waiting = Some(m.invests.len());
                m.invests.push(MInvest { amount, at: m.now, open: true });
            }
            (ok, want)
        }
        Op::ApproveInvest { by, back } => {
            let (s, _) = who(by, m.owner);
            let i = m.invests.len().saturating_sub(back + 1);
            let ok = call!(w, [s], try_approve_invest(id(i)));
            let want = s == m.owner && !m.paused && m.target == Some(true) && m.invests.get(i).is_some_and(|p| p.open && m.now < p.at + 2 * HOUR && p.amount <= m.spare());
            if want {
                m.invests[i].open = false;
                m.waiting = None;
                m.cash -= m.invests[i].amount;
                m.lent += m.invests[i].amount;
            }
            (ok, want)
        }
        Op::RejectInvest { by, back } => {
            let (s, named) = who(by, m.guardian.unwrap_or(m.owner));
            let i = m.invests.len().saturating_sub(back + 1);
            let ok = call!(w, [s], try_reject_invest(w.people[named], id(i)));
            let want = s == named && m.stricter_ok(s) && m.invests.get(i).is_some_and(|p| p.open);
            if want {
                m.invests[i].open = false;
                m.waiting = None;
            }
            (ok, want)
        }
        Op::Recall { by, percent } => {
            let (s, named) = who(by, m.agent);
            let amount = m.lent * percent / 100;
            let ok = call!(w, [s], try_recall(w.people[named], w.savings.address, amount));
            // An expired agent key cannot recall; money comes home even from a target since forbidden, and while paused.
            let may = if s == m.agent { m.agent_ok(s) } else { s == m.owner };
            let want = s == named && may && m.target.is_some() && amount > 0 && amount <= m.lent;
            if want {
                m.lent -= amount;
                m.cash += amount;
            }
            (ok, want)
        }
        Op::Withdraw { by, amount } => {
            let (s, _) = who(by, m.owner);
            let ok = call!(w, [s], try_withdraw(w.bank, amount));
            let want = s == m.owner && amount > 0 && amount <= m.cash;
            if want {
                m.cash -= amount;
                m.withdrawn += amount;
            }
            (ok, want)
        }
        Op::SetPayee { by, payee, status: st } => {
            let (s, _) = who(by, m.owner);
            let ok = call!(w, [s], try_set_payee(w.payees[payee], status(st)));
            if s == m.owner { m.status[payee] = st; }
            (ok, s == m.owner)
        }
        Op::BlockPayee { by, payee } => {
            let (s, named) = who(by, m.guardian.unwrap_or(m.owner));
            let ok = call!(w, [s], try_block_payee(w.people[named], w.payees[payee]));
            let want = s == named && m.stricter_ok(s);
            if want { m.status[payee] = 2; }
            (ok, want)
        }
        Op::SetPolicy { by, per, day, buffer } => {
            let (s, _) = who(by, m.owner);
            let ok = call!(w, [s], try_set_policy(Policy { per_payment_cap: per, daily_cap: day, cash_buffer: buffer }));
            let want = s == m.owner && per >= 0;
            if want { (m.per, m.day, m.buffer) = (per, day, buffer); }
            (ok, want)
        }
        Op::SetTarget { by, allowed } => {
            let (s, _) = who(by, m.owner);
            let ok = call!(w, [s], try_set_target(w.savings.address, allowed));
            if s == m.owner { m.target = Some(allowed); }
            (ok, s == m.owner)
        }
        Op::SetAgent { by, agent, days } => {
            let (s, _) = who(by, m.owner);
            let until = m.now + days * DAY;
            let ok = call!(w, [s], try_set_agent(w.people[agent], until));
            let want = s == m.owner;
            if want { (m.agent, m.agent_until) = (agent, until); }
            (ok, want)
        }
        Op::SetGuardian { by, guardian } => {
            let (s, _) = who(by, m.owner);
            let ok = call!(w, [s], try_set_guardian(guardian.map(|g| w.people[g].clone())));
            let want = s == m.owner;
            if want { m.guardian = guardian; }
            (ok, want)
        }
        Op::SetOwner { by, owner, accepts } => {
            let (s, _) = who(by, m.owner);
            let ok = if accepts && s != owner { call!(w, [s, owner], try_set_owner(w.people[owner])) } else { call!(w, [s], try_set_owner(w.people[owner])) };
            // The new owner has to accept; the vault asks both, so handing it to oneself is refused as asking twice.
            let want = s == m.owner && accepts && owner != m.owner;
            if want { m.owner = owner; }
            (ok, want)
        }
        Op::Pause { by } => {
            let (s, named) = who(by, m.guardian.unwrap_or(m.owner));
            let ok = call!(w, [s], try_pause(w.people[named]));
            let want = s == named && m.stricter_ok(s);
            if want { m.paused = true; }
            (ok, want)
        }
        Op::Unpause { by } => {
            let (s, _) = who(by, m.owner);
            let ok = call!(w, [s], try_unpause());
            if s == m.owner { m.paused = false; }
            (ok, s == m.owner)
        }
    }
}

/// Everything the vault says about itself, against the model.
fn agrees(w: &World, m: &Model) -> Result<(), TestCaseError> {
    let v = &w.vault;
    prop_assert_eq!(v.balance(), m.cash, "cash in the vault");
    prop_assert_eq!(w.savings.balance(&v.address), m.lent, "cash lent");
    for (i, p) in w.payees.iter().enumerate() {
        prop_assert_eq!(w.usdc.balance(p), m.paid[i], "payee {}", i);
        prop_assert_eq!(v.payee(p) as u32, m.status[i]);
    }
    prop_assert_eq!(w.usdc.balance(&w.bank), m.withdrawn, "withdrawn");
    prop_assert_eq!(m.cash + m.lent + m.withdrawn + m.paid.iter().sum::<i128>(), m.put_in, "money appeared or vanished");
    prop_assert_eq!((v.owner(), v.agent(), v.agent_expires(), v.paused()), (w.people[m.owner].clone(), w.people[m.agent].clone(), m.agent_until, m.paused));
    prop_assert_eq!(v.guardian(), m.guardian.map(|g| w.people[g].clone()));
    prop_assert_eq!(v.policy(), Policy { per_payment_cap: m.per, daily_cap: m.day, cash_buffer: m.buffer });
    prop_assert_eq!((v.spent_today(), v.spare()), (m.spent(), m.spare()), "spent today, spare cash");
    for (i, b) in m.bills.iter().enumerate() {
        let got = v.bill(&(i as u32 + 1)).unwrap();
        prop_assert_eq!((got.amount, got.period, got.next_due, got.active, got.payee), (b.amount, b.period, b.due, b.active, w.payees[b.payee].clone()), "bill {}", i + 1);
        prop_assert_eq!(v.check(&(i as u32 + 1)), m.verdict(i), "verdict on bill {}", i + 1);
    }
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig { cases: std::env::var("PROPTEST_CASES").ok().and_then(|c| c.parse().ok()).unwrap_or(512), failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn no_sequence_of_calls_by_anyone_breaks_the_rules(ops in prop::collection::vec(op(), 1..60)) {
        let (w, mut m) = world();
        for (n, op) in ops.into_iter().enumerate() {
            let (accepted, should) = step(&w, &mut m, op);
            prop_assert_eq!(accepted, should, "step {}: {:?}: accepted {}, should be {}\n{:?}", n, op, accepted, should, m);
            agrees(&w, &m).map_err(|e| TestCaseError::fail(format!("after step {n}, {op:?}: {e}")))?;
        }
    }
}

/// The test above means little if its sequences never get anywhere: count what they reach.
#[test]
fn the_sequences_reach_every_kind_of_call_both_ways() {
    use proptest::{strategy::ValueTree, test_runner::{Config, RngAlgorithm, TestRng, TestRunner}};
    let mut runner = TestRunner::new_with_rng(Config::default(), TestRng::deterministic_rng(RngAlgorithm::ChaCha));
    let mut seen: std::collections::BTreeMap<std::string::String, (u32, u32)> = Default::default();
    for _ in 0..320 {
        let ops = Box::new(prop::collection::vec(op(), 60)).new_tree(&mut runner).unwrap().current();
        let (w, mut m) = world();
        for op in ops {
            let name = format!("{op:?}").split(|c: char| !c.is_alphanumeric()).next().unwrap().into();
            let (ok, _) = step(&w, &mut m, op);
            let e = seen.entry(name).or_default();
            if ok { e.0 += 1 } else { e.1 += 1 }
        }
    }
    std::println!("{seen:#?}");
    for (name, (yes, no)) in &seen {
        prop_reached(name, *yes, *no);
    }
    assert_eq!(seen.len(), 23, "every operation was tried");
}
fn prop_reached(name: &str, yes: u32, no: u32) {
    assert!(yes >= 25, "{name} was accepted only {yes} times");
    assert!(no >= 25 || matches!(name, "Deposit" | "Wait"), "{name} was refused only {no} times");
}

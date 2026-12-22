//! Randomised and cross-implementation checks of the maths the zkVM guest runs.
use fisc_risk_core::*;

/// The agent (agent/src/risk.ts) predicts what the guest will prove. These are its
/// answers on 400 generated windows (agent/src/fuzz.test.ts writes them): the guest's
/// code must agree on every value at risk, every spacing verdict and every window hash.
#[test]
fn the_guest_agrees_with_the_agent_on_every_generated_window() {
    let text = include_str!("../vectors.txt");
    let mut n = 0;
    for (k, line) in text.lines().filter(|l| !l.starts_with('#')).enumerate() {
        let f: Vec<&str> = line.split(' ').collect();
        let (lag, amount): (u32, i128) = (f[0].parse().unwrap(), f[1].parse().unwrap());
        let points: Vec<Point> = f.get(5).copied().unwrap_or("")
            .split(',')
            .filter(|p| !p.is_empty())
            .map(|p| {
                let (t, v) = p.split_once(':').unwrap();
                Point { ts: t.parse().unwrap(), price: v.parse().unwrap() }
            })
            .collect();
        match (f[2], value_at_risk(&points, amount, lag)) {
            ("-", Err(RiskError::TooFewPoints)) => {}
            (want, got) => assert_eq!(Ok(want.parse::<i128>().unwrap()), got, "vector {k}: value at risk"),
        }
        let uneven: i64 = f[3].parse().unwrap();
        assert_eq!(evenly_spaced(&points).err().map(|i| i as i64).unwrap_or(-1), uneven, "vector {k}: spacing");
        let hash: String = window_hash(&points).iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hash, f[4], "vector {k}: window hash");
        n += 1;
    }
    assert_eq!(n, 400);
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        // xorshift64*: fixed seed, so a failure replays exactly.
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545F4914F6CDD1D)
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

fn window(r: &mut Rng, n: usize) -> Vec<Point> {
    let mut p: i128 = 10_000_000_000_000 + r.below(100_000_000_000_000) as i128;
    (0..n)
        .map(|i| {
            p += p * (r.below(401) as i128 - 200) / 10_000;
            Point { ts: 1_790_000_100 + i as u64 * 300, price: p.max(1) }
        })
        .collect()
}

/// No proof exists for a window with a gap, a repeat, a swap or an irregular step,
/// wherever it is and whatever the prices: check() refuses before any maths.
#[test]
fn no_uneven_window_ever_passes_the_check() {
    let mut r = Rng(0x4649_5343);
    for case in 0..20_000 {
        let lag = 1 + r.below(24) as u32;
        let n = lag as usize + 20 + r.below(40) as usize;
        let mut w = window(&mut r, n);
        let at = 1 + r.below(w.len() as u64 - 2) as usize;
        match r.below(4) {
            0 => {
                w.remove(at);
            }
            1 => w.insert(at, w[at]),
            2 => w.swap(at, at + 1),
            _ => {
                let (down, by) = (r.below(2) == 0, 1 + r.below(299));
                w[at].ts = if down { w[at].ts - by } else { w[at].ts + by };
            }
        }
        let input = Input { points: w, amount: 1 + r.below(1 << 50) as i128, limit_bps: 10_000, lag };
        assert!(matches!(check(&input), Err(RiskError::UnevenWindow { .. })), "case {case}");
    }
}

/// Every proof's journal names exactly one window, amount, limit, lag and result:
/// change any one of them and the journal (what the vault rebuilds and the proof
/// commits to) changes too.
#[test]
fn any_change_to_the_input_changes_the_journal() {
    let mut r = Rng(0x0A11_CE55);
    for case in 0..3_000 {
        let lag = 1 + r.below(12) as u32;
        let n = lag as usize + 20 + r.below(30) as usize;
        let w = window(&mut r, n);
        let input = Input { points: w.clone(), amount: 1 + r.below(1 << 40) as i128, limit_bps: 10_000, lag };
        let (j, var) = check(&input).expect("limit 100% always passes");
        assert!(var >= 0 && var <= input.amount, "case {case}: var {var}");
        let mut w2 = w.clone();
        let i = r.below(w2.len() as u64) as usize;
        w2[i].price += 1 + r.below(1_000) as i128;
        let changed = [
            journal(&window_hash(&w2), input.amount, input.limit_bps, lag, var),
            journal(&window_hash(&w), input.amount + 1, input.limit_bps, lag, var),
            journal(&window_hash(&w), input.amount, input.limit_bps - 1, lag, var),
            journal(&window_hash(&w), input.amount, input.limit_bps, lag + 1, var),
            journal(&window_hash(&w), input.amount, input.limit_bps, lag, var + 1),
        ];
        for (k, c) in changed.iter().enumerate() {
            assert_ne!(c, &j, "case {case}: change {k} left the journal the same");
        }
    }
}

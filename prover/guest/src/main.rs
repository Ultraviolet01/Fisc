//! Runs inside the RISC Zero zkVM. Reads the recorded prices and the move,
//! and commits a journal only if the value at risk is within the limit:
//! a proof cannot exist for a move that breaks the limit.
use fisc_risk_core::{check, Input};
use risc0_zkvm::guest::env;

fn main() {
    let input: Input = env::read();
    let (journal, _var) = check(&input).expect("value at risk is over the limit");
    env::commit_slice(&journal);
}

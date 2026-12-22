//! fisc-prove: makes the RISC Zero proof the risk gate asks for.
//!
//!   fisc-prove image-id
//!   fisc-prove check <input.json>              VaR and journal, no proof
//!   fisc-prove prove <input.json> <out.json> [--groth16] [--selector <hex4>]
//!
//! The input JSON is fisc_risk_core::Input with i128 written as strings.
use anyhow::{bail, Context, Result};
use fisc_risk_core::{check, Input, Point};
/// The guest program the vaults trust, committed as built (prover/guest.bin):
/// guest builds are not byte-identical across machines, so every machine proves
/// this exact program and gets the same image ID.
const GUEST: &[u8] = include_bytes!("../../guest.bin");
use risc0_zkvm::{default_prover, sha::Digestible, ExecutorEnv, ProverOpts};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
struct JsonPoint { ts: u64, price: String }
#[derive(Deserialize)]
struct JsonInput { points: Vec<JsonPoint>, amount: String, limit_bps: u32, lag: u32 }

#[derive(Serialize)]
struct Out {
    image_id: String,
    journal: String,
    journal_digest: String,
    var: String,
    seal: String,
    kind: &'static str,
}

fn read_input(path: &str) -> Result<Input> {
    let j: JsonInput = serde_json::from_str(&std::fs::read_to_string(path)?)?;
    Ok(Input {
        points: j.points.iter().map(|p| Ok(Point { ts: p.ts, price: p.price.parse()? })).collect::<Result<_>>()?,
        amount: j.amount.parse()?,
        limit_bps: j.limit_bps,
        lag: j.lag,
    })
}

fn guest_id() -> risc0_zkvm::sha::Digest {
    risc0_zkvm::compute_image_id(GUEST).expect("prover/guest.bin is a RISC Zero program")
}

fn image_id_hex() -> String {
    hex::encode(guest_id().as_bytes())
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("image-id") => println!("{}", image_id_hex()),
        Some("check") => {
            let input = read_input(args.get(2).context("input path")?)?;
            match check(&input) {
                Ok((j, var)) => println!("{{\"ok\":true,\"var\":\"{var}\",\"journal\":\"{}\"}}", hex::encode(j)),
                Err(e) => println!("{{\"ok\":false,\"error\":\"{e:?}\"}}"),
            }
        }
        Some("prove") => {
            let input = read_input(args.get(2).context("input path")?)?;
            let out_path = args.get(3).context("output path")?;
            let groth16 = args.iter().any(|a| a == "--groth16");
            let selector = args.iter().position(|a| a == "--selector").and_then(|i| args.get(i + 1)).cloned();
            if let Err(i) = fisc_risk_core::evenly_spaced(&input.points) {
                anyhow::bail!("refused before proving: the price window is not evenly spaced at point {i} (a missing, repeated or out-of-order price)");
            }
            let (_, var) = check(&input).map_err(|e| anyhow::anyhow!("refused before proving: {e:?}"))?;
            let env = ExecutorEnv::builder().write(&input)?.build()?;
            let opts = if groth16 { ProverOpts::groth16() } else { ProverOpts::succinct() };
            let t = std::time::Instant::now();
            let info = default_prover().prove_with_opts(env, GUEST, &opts)?;
            let receipt = info.receipt;
            receipt.verify(guest_id())?;
            eprintln!("proved in {:.1}s", t.elapsed().as_secs_f64());
            let journal = receipt.journal.bytes.clone();
            let seal = if groth16 {
                let g = receipt.inner.groth16().context("not a Groth16 receipt")?;
                let sel = match selector {
                    Some(s) => hex::decode(s)?,
                    None => g.verifier_parameters.as_bytes()[..4].to_vec(),
                };
                if sel.len() != 4 { bail!("selector must be 4 bytes") }
                [sel, g.seal.clone()].concat()
            } else {
                Vec::new()
            };
            let _ = receipt.claim()?.digest();
            let out = Out {
                image_id: image_id_hex(),
                journal: hex::encode(&journal),
                journal_digest: hex::encode(Sha256::digest(&journal)),
                var: var.to_string(),
                seal: hex::encode(seal),
                kind: if groth16 { "groth16" } else { "succinct" },
            };
            std::fs::write(out_path, serde_json::to_string_pretty(&out)?)?;
            println!("wrote {out_path}");
        }
        _ => bail!("usage: fisc-prove image-id | check <input> | prove <input> <out> [--groth16]"),
    }
    Ok(())
}

Blend's own contracts, unmodified, for the failure tests in `src/blend_failures.rs`. They come from the
[`blend-contract-sdk` 2.25.0](https://crates.io/crates/blend-contract-sdk/2.25.0) crate (MIT, licence alongside).

`pool.wasm` has SHA-256 `a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e`, which is the code of the
testnet pool Fisc lends to, `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`. `npm run verify-wasm` checks both.

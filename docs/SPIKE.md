# Layerline technical spike

Date: 2026-12-28

## Result

Local FHE spike passed with Hardhat 3, `@fhevm/solidity` 0.14.9, `@fhevm/hardhat-plugin-v3` 0.14.1 and `@fhevm/sdk` 0.14.9.

Verified:

- Encrypted market shares sum to 10,000 bps.
- Placement requires encrypted collateral to cover the encrypted layer limit.
- Public placement bit can be decrypted without revealing terms.
- Claim minus retention, layer cap and remaining aggregate cap calculate on ciphertext.
- Recovery multiplied by encrypted reinsurer share produces individual payments.
- Competing reinsurer and stranger decryption are denied by ACL.
- Aggregate limit erodes by actual payments across multiple claims.
- Reinstatement premium and premium shares calculate on ciphertext.
- Below-retention claim pays zero.
- Claim replay is rejected.
- Silent-zero confidential collateral transfer credits zero, not the requested amount.

## Important design change

The first one-transaction settlement exceeded FHEVM's HCU transaction-depth limit. Settlement is now phased:

1. `calculateClaim`
2. `settleClaimShare` once per reinsurer
3. `finaliseClaim`
4. `recordPremiumShare` once per reinsurer

Shares and premium rate use `euint16`; monetary values use `euint64`.

## BSC testnet status

Deployed on 2026-12-28 after the deployer received 0.1 tBNB:

- Deployer/cedent address: `0x8Bab62A169Dbebc4Fb18A1c9484145a2BC32cadE`
- Layerline contract: `0x10b28B3D4eF0938e27DC855E68B58494CF727992`
- Deployment tx: `0xfc2f3106fc4f43bb831fcf22b2ff42bd07ee29fe3557bad0040f6eddae939576` (block 151182727, success, code verified)
- Chain verified by RPC: 97
- Confidential token: Zama cUSDCMock `0xbD875FBC6048461f703691793049Da082CeF9e78`
- Demo signer wallets generated locally (git-ignored, mode 0600) and funded with 0.01 tBNB each; cedent balance after funding: 0.0597494182 tBNB

Seeding completed on 2026-12-29. It was first blocked by the Zama testnet
relayer: `GET /v2/keyurl` answered in about one second while
`POST https://relayer.testnet.zama.org/v2/input-proof` returned no headers
and no queued-job progress (one request waited over 20 minutes; a 09:00 WAT
retry timed out on all five attempts, no transaction sent). Diagnosis
(`docs/RELAYER-DIAGNOSIS.md`) showed the config was correct and the blocker
relayer-side; when a real encryption succeeded in about 26 seconds at about
09:40 UTC, the resumable seed was re-run with
`LAYERLINE_SEED_RELAYER_TIMEOUT_MS=300000` and finished end to end: treaty 1
created (tx `0xd0afe415ecec4d919cfb3c187e3a6f24a727d72cbe8fdc0619640e5b45e9a574`),
placed (finalise tx `0x0031226aef5c22fc63f6af1b964ed29646ff2a2ff37cadf1764e85dcb935a450`),
demo claim 1 settled (finalise tx `0x285a3f61a6eca8f069a34d4f58a1921b0d2fa628c9e9695dd25a35aecafc25fb`)
and premium shares recorded (last tx
`0x23cf4e2c0a15f66a0d42bad2a58a0192b03a6ca5f489191022692a88fa3b03fa`).
All 34 recorded receipts were re-verified and on-chain reads confirm
Placed + claim settled. The seed script passes Sepolia key verification
(BSC testnet has no KMSGeneration contract; read-only Sepolia client, all
transactions still chain 97). See `docs/BSC-TESTNET-SEEDING.md` and
`docs/deployment-bsc-testnet.json`.

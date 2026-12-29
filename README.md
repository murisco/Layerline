# Layerline

**Reinsurance treaties settle onchain. Treaty economics stay private.**

Layerline is a confidential excess-of-loss reinsurance settlement platform for the BNB Chain Privacy Hackathon, Zama track. An insurer (the cedent) buys protection from several reinsurers. Retention, layer limit, aggregate limit, market shares, collateral, claim amounts, recoveries and reinstatement premium stay encrypted with Zama FHE. The contract still calculates placement, claim recovery, each reinsurer's payment, aggregate-limit erosion and reinstatement premium.

> Status: deployed and seeded on BSC testnet (chain 97) at `0x10b28B3D4eF0938e27DC855E68B58494CF727992` (deploy tx `0xfc2f3106fc4f43bb831fcf22b2ff42bd07ee29fe3557bad0040f6eddae939576`). On 2026-12-29, after the Zama testnet relayer recovered from input-proof timeouts, the resumable seed created demo treaty 1 (tx `0xd0afe415ecec4d919cfb3c187e3a6f24a727d72cbe8fdc0619640e5b45e9a574`), submitted all three reinsurers' encrypted shares and collateral, finalised placement as placed (tx `0x0031226aef5c22fc63f6af1b964ed29646ff2a2ff37cadf1764e85dcb935a450`), settled demo claim 1 (finalise tx `0x285a3f61a6eca8f069a34d4f58a1921b0d2fa628c9e9695dd25a35aecafc25fb`) and recorded each reinstatement-premium share (last tx `0x23cf4e2c0a15f66a0d42bad2a58a0192b03a6ca5f489191022692a88fa3b03fa`). All 34 recorded transactions were re-verified against BSC testnet receipts, and on-chain reads show treaty 1 Placed with claim 1 settled. Demo terms are public constants so judges can check authorised decryption against known inputs; amounts themselves stay encrypted on-chain. Local contract tests pass (5/5). No mainnet or real funds are used. See `docs/deployment-bsc-testnet.json` and `docs/BSC-TESTNET-SEEDING.md`.

## Live proof (BSC testnet, chain 97)

| Item | Link |
|---|---|
| Live app | https://layerline-production-f0e5c858.up.railway.app |
| Layerline contract | [`0x10b28B3D4eF0938e27DC855E68B58494CF727992`](https://testnet.bscscan.com/address/0x10b28B3D4eF0938e27DC855E68B58494CF727992) |
| Deployment | [`0xfc2f3106…39576`](https://testnet.bscscan.com/tx/0xfc2f3106fc4f43bb831fcf22b2ff42bd07ee29fe3557bad0040f6eddae939576) |
| Treaty 1 created | [`0xd0afe415…a574`](https://testnet.bscscan.com/tx/0xd0afe415ecec4d919cfb3c187e3a6f24a727d72cbe8fdc0619640e5b45e9a574) |
| Placement finalised (placed) | [`0x0031226a…a450`](https://testnet.bscscan.com/tx/0x0031226aef5c22fc63f6af1b964ed29646ff2a2ff37cadf1764e85dcb935a450) |
| Claim 1 finalised (settled) | [`0x285a3f61…5fb`](https://testnet.bscscan.com/tx/0x285a3f61a6eca8f069a34d4f58a1921b0d2fa628c9e9695dd25a35aecafc25fb) |
| Reinstatement premium, last share | [`0x23cf4e2c…3fa`](https://testnet.bscscan.com/tx/0x23cf4e2c0a15f66a0d42bad2a58a0192b03a6ca5f489191022692a88fa3b03fa) |

All 34 recorded transactions, parties and public demo terms are in
[`docs/deployment-bsc-testnet.json`](docs/deployment-bsc-testnet.json);
the honest onchain/local/not-done split is in
[`docs/FALLBACK-PROOF.md`](docs/FALLBACK-PROOF.md).

## Why confidentiality is essential

Reinsurance terms reveal an insurer's risk appetite and each reinsurer's book. Competitors should not learn retention, capacity, market share, collateral, claim size or remaining limit from a public chain. Layerline publishes only treaty existence, participants, timing, status and settlement events.

## How it works

1. The cedent creates a treaty with encrypted retention, layer limit, aggregate limit and reinstatement-premium rate.
2. Each reinsurer submits an encrypted market share and confidential-token collateral.
3. The contract checks encrypted shares total 10,000 bps and collateral covers the layer. Only a public **placed / not placed** bit is revealed.
4. An adjuster submits an encrypted approved claim with a document hash.
5. Layerline calculates `min(max(claim - retention, 0), layer limit, remaining aggregate limit)`.
6. Each reinsurer share settles in its own transaction, capped by that reinsurer's credited collateral.
7. Aggregate limit erodes by actual payments. Reinstatement premium is calculated and recorded by share.
8. The cedent receives confidential-token recovery. Each party decrypts only authorised values; the auditor receives a solvency bit.

Settlement is phased because FHEVM enforces per-transaction homomorphic-computation depth limits. A single transaction for every reinsurer, premium share and transfer exceeded the local HCU depth limit during the spike.

## Confidentiality matrix

| Data | Public | Cedent | Each reinsurer | Adjuster | Auditor |
|---|---|---|---|---|---|
| Treaty, participants, dates, status | Yes | Yes | Yes | Yes | Yes |
| Retention and limits | No | Yes | No | No | No |
| Market share | No | No | Own only | No | No |
| Collateral | No | Aggregate | Own only | No | Solvency bit |
| Claim amount | No | Yes | No | Yes | No |
| Recovery | Settled bit | Yes | Own payment | No | No |
| Remaining aggregate limit | No | Yes | No | No | Solvency bit |
| Reinstatement premium | No | Total | Own share | No | No |

Addresses, timing and transaction count remain public. FHE encrypts amounts and balances, not identity or metadata.

## Judge path

1. Open the seeded treaty in `app/` and inspect the public view.
2. Switch between Public, Cedent, Reinsurer B and Auditor.
3. Move the claim slider and simulate authorised decryption.
4. Review the privacy matrix and proof/status section.
5. Run the contract tests to verify encrypted placement, ACL denial, settlement, erosion, replay protection and silent-zero collateral handling.

The frontend reads the live BSC testnet contract (treaty count, parties, status, ciphertext handles) with no wallet needed, and the wallet path — connect, switch/add chain 97, role detection, treaty actions, Zama encrypt/decrypt — is wired. The role-switcher tour below it remains a clearly labelled simulation with fictional amounts. A live in-browser user-decryption proof with an authorised demo wallet is still to be demonstrated; the seeded treaty's amounts are encrypted on-chain and the demo inputs are public in the deployment record.

## Run locally

Requirements: Node.js 22.23.4 or later.

```bash
npm install
npm run build
npm test
npm run serve
```

Then open `http://localhost:8000`.

## BSC testnet deployment

Layerline targets BNB Smart Chain testnet, chain 97, and Zama's ERC-7984 `cUSDCMock` at `0xbD875FBC6048461f703691793049Da082CeF9e78`.

```bash
cp .env.example .env
# Add a disposable faucet-funded testnet key to .env, and choose generated
# or supplied demo role keys (see docs/BSC-TESTNET-SEEDING.md)
LAYERLINE_SEED_DRY_RUN=1 npm run seed:bsc-testnet   # read-only preflight
npm run deploy:bsc-testnet
npm run seed:bsc-testnet
```

The deploy and seed scripts refuse any chain other than 97 and check the confidential token before signing. Never use a mainnet key. Seeding creates a demo treaty with three reinsurers, encrypted shares and collateral (minted USDCMock wrapped into cUSDCMock), finalised placement through the Zama relayer, and a settled demo claim. Public addresses and transaction hashes are recorded in `docs/deployment-bsc-testnet.json`; private keys stay in the git-ignored `.env` or `.layerline-seed-wallets.json` and are never written to the record. The seed script is resumable after a failure. Full runbook: `docs/BSC-TESTNET-SEEDING.md`.

## Proof package (onchain seed + local lifecycle, honest status)

Treaty 1 is seeded, placed and claim-settled on BSC testnet; every transaction hash is in `docs/deployment-bsc-testnet.json`. Judges can also verify the full lifecycle with decrypted amounts locally — placement, claim settlement, aggregate-limit erosion and ACL denial — with `npx hardhat run scripts/local-demo.ts` (Hardhat FHEVM, chain 31337, clearly labelled LOCAL; it creates no onchain treaty). [`docs/FALLBACK-PROOF.md`](docs/FALLBACK-PROOF.md) separates what is onchain on BSC testnet (deployment, seeded treaty 1, placement, settled claim 1, with explorer links), what is proven locally (demo output and 5/5 tests), and what is not done yet (in-browser authorised decryption proof, second demo claim, public site/submission), and records the earlier relayer blocker and how seeding completed once it recovered.

## Architecture

- `contracts/Layerline.sol` — treaty lifecycle and FHE settlement engine
- `contracts/interfaces/IConfidentialToken.sol` — minimal ERC-7984 surface
- `contracts/mocks/MockConfidentialToken.sol` — local silent-zero transfer test double
- `test/Layerline.ts` — Hardhat FHEVM lifecycle and ACL tests
- `app/` — professional static judge-path frontend
- `scripts/deploy-bsc-testnet.ts` — guarded BSC testnet deployment
- `scripts/seed-bsc-testnet.ts` — resumable demo treaty seeding with the Zama SDK
- `scripts/lib/deployment-record.ts` — public deployment record writer (no secrets)
- `docs/deployment-bsc-testnet.json` — public addresses and transaction hashes
- `docs/BSC-TESTNET-SEEDING.md` — deployment and seeding runbook

## Safety and honest limits

- ERC-7984 transfers can silently transfer zero. Layerline credits only the token's returned actual amount.
- ERC-7984 operator approval is time-limited but unlimited in amount. The wallet flow must warn reinsurers and use the shortest practical expiry.
- Placement finalisation verifies the KMS public-decryption proof on-chain; a relayer cannot forge the placed bit.
- Claim truth is not proven by FHE. The adjuster is a trusted role for confirming a covered loss.
- This is settlement infrastructure for a hackathon testnet, not a licensed reinsurance contract or legal advice.
- Participant addresses, timing and claim frequency are public.
- Rounding dust from share division remains in the treaty pool.
- Production use would require identity, sanctions, licensing, reporting and jurisdiction controls.

## Roadmap

1. Demonstrate live in-browser authorised decryption of treaty 1 with a demo role wallet, and publish the demo site.
2. Optionally settle demo claim 2 (exhausts the aggregate limit) and record the video/X submission pack.
3. Add claim document proofs and auditor selective disclosure.
4. Add treaty renewal, collateral top-up and withdrawal after expiry.
5. Independent security review before any mainnet launch.

## AI disclosure

Layerline is being built with AI assistance. Product direction and final submission decisions remain with the entrant.

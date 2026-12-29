# BSC testnet deployment and seeding runbook

Layerline runs on BNB Smart Chain testnet only (chain 97) for the hackathon.
No mainnet deployment, no real funds, and no public submission step is part of
this runbook.

Status (2026-12-29): **seeded.** Layerline is deployed on BSC testnet at
`0x10b28B3D4eF0938e27DC855E68B58494CF727992` (tx
`0xfc2f3106fc4f43bb831fcf22b2ff42bd07ee29fe3557bad0040f6eddae939576`,
block 151182727). After the Zama testnet relayer recovered from the
input-proof timeouts described below (real encryption succeeded in about
26 seconds at about 09:40 UTC; see `docs/RELAYER-DIAGNOSIS.md`), the
resumable seed was re-run the same morning with
`LAYERLINE_SEED_RELAYER_TIMEOUT_MS=300000`,
`LAYERLINE_SEED_GAS_TOPUP_BNB=0.01` and
`LAYERLINE_SEED_CEDENT_RESERVE_BNB=0.01`, and completed with exit code 0:
treaty 1 created (tx
`0xd0afe415ecec4d919cfb3c187e3a6f24a727d72cbe8fdc0619640e5b45e9a574`,
block 151279660), all three reinsurers minted/wrapped cUSDCMock and
submitted encrypted shares and collateral, placement submitted (tx
`0x9a0f99e6911c71afe1e81b5471f5d3d4694007546c9b844abcfed9bd0f08c6bd`) and
finalised as placed after public decryption of the placed bit (tx
`0x0031226aef5c22fc63f6af1b964ed29646ff2a2ff37cadf1764e85dcb935a450`,
block 151280259), demo claim 1 calculated (tx
`0x9148f24a35af7c0620d5af715f4cc6f151452ee42ad23d920025b21efa1b1745`),
settled per reinsurer share, finalised (tx
`0x285a3f61a6eca8f069a34d4f58a1921b0d2fa628c9e9695dd25a35aecafc25fb`,
block 151280376), and each reinstatement-premium share recorded (last tx
`0x23cf4e2c0a15f66a0d42bad2a58a0192b03a6ca5f489191022692a88fa3b03fa`,
block 151280411). The deployment record
(`docs/deployment-bsc-testnet.json`, status `seeded`, `lastError: null`)
holds all 34 transactions; every receipt was re-verified as successful at
its recorded block, and on-chain reads confirm treaty 1 is Placed, all
three positions have share and collateral submitted, and claim 1 is
settled. Amounts stay encrypted on-chain; the expected recovery (600 of
the 850 demo claim) follows from the public demo terms below and has not
been user-decrypted on BSC testnet yet. Re-running the seed script remains
safe and resumable; it would skip the completed treaty.

History: seeding was blocked on 2026-12-28/29 at the first treaty-term
encryption — `POST https://relayer.testnet.zama.org/v2/input-proof`
returned no response headers and no queued-job progress while
`GET /v2/keyurl` answered in about one second, including a 2026-12-29
09:00 WAT retry where all five attempts timed out and no transaction was
sent. Encryption uses Sepolia key verification (read-only; BSC testnet
has no KMSGeneration contract), `@fhevm/sdk` 0.14.10, a fresh client per
retry, single-thread runtime, and proxy-aware Node fetch timeouts. The
blocker was relayer-side and cleared without any config change; see
`docs/RELAYER-DIAGNOSIS.md`.

## What seeding creates

One demo treaty with public demo terms, so judges can verify authorised
decryption against known inputs:

| Term | Value |
|---|---|
| Retention | 250 cUSDCMock |
| Layer limit | 1,000 cUSDCMock |
| Aggregate limit | 1,500 cUSDCMock |
| Reinstatement premium | 1,000 bps (10% of recovery) |
| Reinsurer shares | 5,000 / 3,000 / 2,000 bps |
| Reinsurer collateral | 750 / 450 / 300 cUSDCMock |
| Demo claim 1 | 850, expected recovery 600 |
| Demo claim 2 (optional) | 2,000, expected recovery 900 |

Amounts are cUSDCMock base units at 6 decimals. Each reinsurer mints public
USDCMock and wraps a round 2,000 into cUSDCMock, so the public wrap amount
does not reveal that reinsurer's collateral. Collateral totals the aggregate
limit, so the auditor solvency bit stays true after the demo claim.

By default one claim is settled, leaving the treaty placed with remaining
capacity. Set `LAYERLINE_SEED_CLAIMS=2` to also settle the second claim,
which exhausts the aggregate limit, or `0` to only place the treaty.

## Prerequisites

1. Node.js 22.23.4 or later, then `npm install`.
2. A disposable BSC testnet wallet for the cedent/deployer, funded from a
   BSC testnet faucet. Never use a mainnet key.
3. Enough testnet BNB in the cedent wallet to fund the demo signers.
   The seed preflight estimates this and refuses to start if the cedent is
   short. With default settings it budgets top-ups of 0.05 tBNB for each of
   the three reinsurers and the adjuster, plus a 0.02 tBNB cedent reserve,
   so about 0.22 tBNB plus deployment gas. Lower
   `LAYERLINE_SEED_GAS_TOPUP_BNB` if the faucet gives less, or fund the
   signer wallets directly.
4. Demo role keys, either:
   - generated once by the seed script with
     `LAYERLINE_SEED_GENERATE_WALLETS=1`, saved to the git-ignored
     `.layerline-seed-wallets.json` (mode 0600), or
   - supplied in `.env` as `LAYERLINE_REINSURER_A_PRIVATE_KEY`,
     `LAYERLINE_REINSURER_B_PRIVATE_KEY`, `LAYERLINE_REINSURER_C_PRIVATE_KEY`,
     `LAYERLINE_ADJUSTER_PRIVATE_KEY`, and `LAYERLINE_AUDITOR_ADDRESS`
     (or `LAYERLINE_AUDITOR_PRIVATE_KEY`).

Generated keys are needed later to decrypt each role's own values in the
demo, which is why they are saved locally. They are disposable testnet keys:
never use them on mainnet, never commit or share the file. `.env`,
`.env.*` (except `.env.example`) and `.layerline-seed-wallets.json` are
git-ignored.

## Steps

```bash
cp .env.example .env
# Edit .env: add the cedent testnet key and choose generated or supplied role keys.

npm run build
npm test
npm run typecheck

# Read-only preflight. Sends nothing, writes nothing.
# Exit code 2 with a blocker list means "not ready yet".
LAYERLINE_SEED_DRY_RUN=1 npm run seed:bsc-testnet

# Deploy (chain 97 guard, records address and tx hash).
npm run deploy:bsc-testnet

# Seed the demo treaty (resumable; see below). Hardhat does not load .env
# automatically in this project, so export it first:
set -a; . ./.env; set +a
LAYERLINE_SEED_GAS_TOPUP_BNB=0.01 LAYERLINE_SEED_CEDENT_RESERVE_BNB=0.01 \
  LAYERLINE_SEED_RELAYER_TIMEOUT_MS=300000 npm run seed:bsc-testnet
```

On Windows or other shells without inline environment variables, set
`LAYERLINE_SEED_DRY_RUN=1` in `.env` for the preflight, then remove it
before the live seed run.

## What the seed script does

1. Refuses any chain other than 97. The Hardhat network config also pins
   chain 97, so a mainnet RPC URL is rejected before signing.
2. Checks Layerline is wired to Zama's cUSDCMock
   `0xbD875FBC6048461f703691793049Da082CeF9e78`, that its underlying token
   is USDCMock `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`, and that
   decimals are 6 with wrap rate 1. These were verified read-only against
   BSC testnet on 2026-12-28, including that USDCMock
   `mint(address,uint256)` is public and cUSDCMock
   `wrap(address,uint256)` exists.
3. Resolves the five roles and checks they are distinct.
4. Runs the balance preflight and stops before any transaction if funding
   is short, listing exactly what to fund.
5. Tops up signer wallets from the cedent where needed.
6. Creates the treaty with encrypted terms using the Zama SDK
   (`@fhevm/sdk`) BSC testnet preset and relayer.
7. For each reinsurer: mints USDCMock, approves the wrapper, wraps into
   cUSDCMock, sets Layerline as ERC-7984 operator for 24 hours by default
   (time-limited but unlimited in amount, so the wallet must stay
   disposable), then submits the encrypted share and encrypted collateral.
8. Submits placement, publicly decrypts only the placed bit through the
   Zama relayer with retries, and finalises placement with the KMS proof
   verified on-chain.
9. Settles the demo claim(s) in phases: calculate, settle each reinsurer
   share, finalise, record each reinstatement-premium share.
10. Verifies the treaty is Placed with three reinsurers and settled
    claim(s), then prints a public summary.

Every confirmed transaction is recorded immediately in
`docs/deployment-bsc-testnet.json` with its step name, actor role, hash and
block number. The record contains public addresses and hashes only; the
record writer refuses secret-looking fields and scrubs long hex strings
from stored error messages.

## Resuming after a failure

Re-run `npm run seed:bsc-testnet`. The script reads the record plus
on-chain state (treaty status, submitted share/collateral flags, claim
state, operator status, allowances) and skips completed steps. Keep
`docs/deployment-bsc-testnet.json` and `.layerline-seed-wallets.json`
between runs; without the record, premium-share steps rely on catching the
contract's `AlreadySubmitted` error, and without the generated keys the
demo roles cannot sign or decrypt.

If placement finalises as not placed, the treaty cannot be repaired in
place because shares and collateral are already submitted. Investigate the
cause, then start a fresh treaty on the same contract with
`LAYERLINE_SEED_FORCE_NEW_TREATY=1`. The old treaty and its transaction
hashes stay in the record.

## Known limits and blockers to expect

- Faucet funding is the main practical blocker. The preflight names the
  exact shortfall before sending anything.
- Zama relayer encryption and public decryption can take seconds to
  minutes. Input-proof POSTs waited over 20 minutes with no response
  headers during the 2026-12-28/29 degradation, then recovered (real
  encryption about 26 seconds; the successful seed used a five-minute
  per-request timeout). The seed script defaults to one hour per relayer
  request (`LAYERLINE_SEED_RELAYER_TIMEOUT_MS`) and retries encryption
  five times with a fresh client. Placement decryption retries
  (`LAYERLINE_SEED_DECRYPT_ATTEMPTS`, `LAYERLINE_SEED_DECRYPT_DELAY_SECONDS`).
  Probe first with `node scripts/probe-relayer.mjs encrypt-bsc 150000` if
  it hangs again.
- Demo terms are public constants in the seed script. Confidentiality of
  the seeded treaty is therefore demonstrative, not real; a production
  treaty must keep inputs private and use a security-reviewed deployment.
- Participant addresses, timing, wrap amounts and transaction count are
  public. FHE encrypts amounts and balances, not metadata.
- The adjuster is a trusted role for claim truth. FHE does not prove a
  covered loss happened.

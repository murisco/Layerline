# Layerline fallback proof

Date: 2026-12-29

This document is the honest proof package for judges. It was first written
as a fallback while BSC testnet demo-treaty seeding was blocked by the Zama
relayer; seeding completed on 2026-12-29 once the relayer recovered.
Read the three sections separately:

1. **Onchain on BSC testnet:** the Layerline contract is deployed, demo
   treaty 1 is created and placed, and demo claim 1 is settled with
   reinstatement-premium shares recorded.
2. **Local only:** the full treaty lifecycle with decrypted amounts
   (placement, claim settlement, aggregate-limit erosion, ACL denial) is
   proven on Hardhat's in-process FHEVM network by `scripts/local-demo.ts`
   and the contract tests.
3. **Not done yet:** in-browser authorised user-decryption proof with a
   demo role wallet, the optional second demo claim, and any public
   site/submission (see below).

No mainnet deployment, no real funds, and no submission step are part of
this package.

## 1. Onchain: BSC testnet deployment and seeded treaty (chain 97)

Source of truth: `docs/deployment-bsc-testnet.json`.

| Item | Value |
|---|---|
| Network | BNB Smart Chain testnet, chain 97 |
| Layerline contract | [`0x10b28B3D4eF0938e27DC855E68B58494CF727992`](https://testnet.bscscan.com/address/0x10b28B3D4eF0938e27DC855E68B58494CF727992) |
| Deployment transaction | [`0xfc2f3106fc4f43bb831fcf22b2ff42bd07ee29fe3557bad0040f6eddae939576`](https://testnet.bscscan.com/tx/0xfc2f3106fc4f43bb831fcf22b2ff42bd07ee29fe3557bad0040f6eddae939576) (block 151182727, success) |
| Deployer / cedent | `0x8Bab62A169Dbebc4Fb18A1c9484145a2BC32cadE` |
| Confidential token (Zama cUSDCMock) | `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| Underlying token (USDCMock) | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |
| Treaty ID | `1` — created in tx [`0xd0afe415ecec4d919cfb3c187e3a6f24a727d72cbe8fdc0619640e5b45e9a574`](https://testnet.bscscan.com/tx/0xd0afe415ecec4d919cfb3c187e3a6f24a727d72cbe8fdc0619640e5b45e9a574) (block 151279660) |
| Placement | `placed: true, finalised: true` — submit tx `0x9a0f99e6911c71afe1e81b5471f5d3d4694007546c9b844abcfed9bd0f08c6bd`, finalise tx [`0x0031226aef5c22fc63f6af1b964ed29646ff2a2ff37cadf1764e85dcb935a450`](https://testnet.bscscan.com/tx/0x0031226aef5c22fc63f6af1b964ed29646ff2a2ff37cadf1764e85dcb935a450) (block 151280259) |
| Demo claim 1 | status `settled` — calculate tx `0x9148f24a35af7c0620d5af715f4cc6f151452ee42ad23d920025b21efa1b1745`, finalise tx [`0x285a3f61a6eca8f069a34d4f58a1921b0d2fa628c9e9695dd25a35aecafc25fb`](https://testnet.bscscan.com/tx/0x285a3f61a6eca8f069a34d4f58a1921b0d2fa628c9e9695dd25a35aecafc25fb) (block 151280376); premium shares recorded, last tx `0x23cf4e2c0a15f66a0d42bad2a58a0192b03a6ca5f489191022692a88fa3b03fa` (block 151280411) |

The record holds 34 confirmed transactions in total: deployment, four
gas-funding transfers to the demo signer wallets (blocks
151182823–151182855), and the 29 seeding transactions (treaty creation;
per-reinsurer mint/approve/wrap/set-operator/submit-share/
submit-collateral; placement submit/finalise; claim calculate, three
share settlements, finalise, and three premium-share records). Every
receipt was re-verified as successful at its recorded block on
2026-12-29, and on-chain reads confirm treaty 1 is Placed
(`treatyParties` status 2), all three reinsurer positions have share and
collateral submitted, `nextTreatyId` is 2, and claim 1 is settled with
document hash
`0x51b7057e0739ebb28850c28ed4ea04e70d84adddd7e3ce2f1c885345a561513f`.
Amounts stay encrypted on-chain: the demo inputs are public constants
(retention 250, layer 1,000, aggregate 1,500, shares 5,000/3,000/2,000
bps, collateral 750/450/300, claim 850, expected recovery 600, all in
cUSDCMock units at 6 decimals), but no BSC amount has been user-decrypted
yet, so the recovery figure is expected from the public inputs, not read
back from chain. Anyone can confirm the public state from the contract's
explorer page above and from `docs/deployment-bsc-testnet.json`.

## 2. Local only: end-to-end FHEVM demo

`scripts/local-demo.ts` runs the complete lifecycle on Hardhat's in-process
FHEVM network (chain 31337) with `MockConfidentialToken`. It refuses to run
on any other chain, sends nothing to BSC testnet or mainnet, and every line
of output is labelled `[LOCAL]`. Local contract addresses and ciphertext
handles in the output are ephemeral Hardhat values, not BSC addresses, and
the handles differ on every run because encryption is randomised; every
other line, including all amounts, is identical.

Demo terms mirror the BSC seed terms in
`docs/BSC-TESTNET-SEEDING.md`, in plain demo units instead of 6-decimal
cUSDCMock base units:

| Term | Value |
|---|---|
| Retention | 250 |
| Layer limit | 1,000 |
| Aggregate limit | 1,500 |
| Reinstatement premium | 1,000 bps (10% of recovery) |
| Reinsurer shares | 5,000 / 3,000 / 2,000 bps |
| Reinsurer collateral | 750 / 450 / 300 |
| Claim 1 | 850 → recovery 600, payments 300/180/120, premium 60 |
| Claim 2 | 2,000 → recovery 900 (capped by remaining aggregate), payments 450/270/180, premium 90 |

The script asserts every number below and exits non-zero if any check fails.

### Reproduce it

```bash
npm install
npm run build
npx hardhat run scripts/local-demo.ts
npm test
npm run typecheck
```

### Output from the 2026-12-29 run (exit code 0)

```text
=== Layerline LOCAL fallback proof (Hardhat FHEVM, chain 31337) ===
[LOCAL] Not BSC testnet. Not mainnet. No real funds. No onchain treaty is created by this run.
[LOCAL] deploy: MockConfidentialToken=0x5fbdb2315678afecb367f032d93f642f64180aa3 Layerline=0xe7f1725e7734ce288f8367e1bb143e90bb3f0512
[LOCAL] treaty: created treatyId=1 with encrypted retention=250 layer=1000 aggregate=1500 premiumBps=1000
[LOCAL] placement input: reinsurer A submitted encrypted share=5000bps collateral=750
[LOCAL] placement input: reinsurer B submitted encrypted share=3000bps collateral=450
[LOCAL] placement input: reinsurer C submitted encrypted share=2000bps collateral=300
[LOCAL] placement: public placed bit=true, status=Placed (shares total 10000bps, collateral 1500 >= layer 1000)
[LOCAL] authorised decrypt: cedent retention=250 layer=1000 aggregate=1500 remaining=1500 totalCollateral=1500; reinsurer B own share=3000bps collateral=450
[LOCAL] auditor: solvency bit=true (auditor sees the bit, not the amounts)
[LOCAL] ACL denial: reinsurer A decrypting reinsurer B share -> denied (User 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 is not authorized to decrypt handle 0xa8baf25987ea6319ce9b78320489d7567a88bda79d000000000000007a690300!)
[LOCAL] ACL denial: stranger decrypting reinsurer B collateral -> denied (User 0x976EA74026E726554dB657fA54763abd0C3a0aa9 is not authorized to decrypt handle 0x9b9de0335ca43e6ae3b111670fb6c58eecab3fd852ff0000000000007a690500!)
[LOCAL] ACL denial: reinsurer A decrypting cedent retention -> denied (User 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 is not authorized to decrypt handle 0x96a0f7aaab432530ac9bffe65dd9a4e9dc5dcdcb42000000000000007a690500!)
[LOCAL] ACL denial: stranger decrypting auditor solvency bit -> denied (User 0x976EA74026E726554dB657fA54763abd0C3a0aa9 is not authorized to decrypt handle 0xa19b48f28e60c4a2b57e64cd7b7e7ee84e78cc089bff0000000000007a690000!)
[LOCAL] claim 1 settlement: claim=850 recovery=600 payments A/B/C=300/180/120 reinstatementPremium=60 cedentBalance=600
[LOCAL] aggregate erosion: remainingAggregateLimit 1500 -> 900 after claim 1
[LOCAL] claim 2 settlement: claim=2000 recovery=900 (capped by remaining aggregate) payments A/B/C=450/270/180 reinstatementPremium=90 cedentBalance=1500
[LOCAL] aggregate erosion: remainingAggregateLimit 900 -> 0 after claim 2; totalRecoveries=1500 premiumOwed=150; reinsurer B collateral=0 paidLosses=450 premiumReceivable=45
[LOCAL] PASS: placement, claim settlement, aggregate erosion and ACL denial all verified locally.
[LOCAL] Reminder: this is local proof only. (At the time of this run no BSC treaty existed yet; treaty 1 was seeded later on 2026-12-29 — see section 1.)
```

What this proves, locally:

- **Treaty placement:** encrypted shares totalling 10,000 bps and encrypted
  collateral covering the layer produce a public `placed = true` bit without
  revealing the terms; placement is finalised with the KMS proof check.
- **Authorised decryption:** the cedent decrypts the treaty terms, reinsurer
  B decrypts only its own share/collateral, and the auditor decrypts only
  the solvency bit.
- **ACL denial:** a competing reinsurer cannot decrypt another reinsurer's
  share or the cedent's retention, and a stranger cannot decrypt collateral
  or the solvency bit.
- **Claim settlement:** claim 850 settles as recovery 600 split 300/180/120
  with reinstatement premium 60, paid to the cedent's confidential balance.
- **Aggregate erosion:** remaining aggregate limit falls 1,500 → 900 → 0
  across the two claims; claim 2's recovery is capped at the remaining 900.

### Contract tests (2026-12-29, 5/5 passing)

```text
$ npm run build        # exit 0, "No contracts to compile"
$ npm test             # exit 0
  Layerline confidential reinsurance treaty
    ✔ places a treaty only when encrypted shares total 100% and collateral covers the layer
    ✔ denies decryption to a competing reinsurer and to a stranger
    ✔ settles excess-of-loss claims, erodes aggregate limit and records reinstatement premium
    ✔ pays zero below retention and rejects claim replay
    ✔ credits only actual collateral when a confidential transfer silently transfers zero
  5 passing (5 nodejs)
$ npm run typecheck    # exit 0
```

## 3. History: the relayer blocker, and what is not done yet

Creating a treaty on BSC testnet needs encrypted inputs with an input proof
from the Zama testnet relayer. That step was blocked on 2026-12-28/29:

- `GET https://relayer.testnet.zama.org/v2/keyurl` responded in about
  1–1.5 seconds, so the relayer was reachable.
- `POST https://relayer.testnet.zama.org/v2/input-proof` returned no
  response headers and no queued-job progress; one request waited over
  20 minutes, and a 2026-12-29 09:00 WAT retry saw all five treaty-term
  encryption attempts time out with no transaction sent.
- Diagnosis (`docs/RELAYER-DIAGNOSIS.md`) ruled out API key, preset,
  chain ID, contract address, SDK version and Node-vs-browser causes: the
  config matched official docs and other BSC submissions, and the failure
  was relayer-side queueing/degradation.
- At about 09:38–09:40 UTC on 2026-12-29 the relayer recovered: a real
  BSC-testnet encryption through the exact seed setup succeeded in about
  26 seconds. The seed was re-run promptly with
  `LAYERLINE_SEED_RELAYER_TIMEOUT_MS=300000` and completed end to end
  (section 1), with no config change.

Not done yet, honestly:

- **In-browser authorised decryption proof:** the frontend reads the live
  contract and the wallet/decrypt path is wired, but decrypting treaty 1
  amounts with an authorised demo wallet in the browser has not been
  demonstrated yet.
- **Demo claim 2** (2,000, expected recovery 900, exhausting the
  aggregate limit) has not been settled on BSC testnet; it is proven
  locally in section 2. The seed can settle it with
  `LAYERLINE_SEED_CLAIMS=2` on a resumable re-run.
- **No public site, video, X post or HackQuest submission** yet
  (this repository is the public code release). Nothing here is mainnet and no real funds are involved.
- Demo terms are public constants, so treaty 1 confidentiality is
  demonstrative; a production treaty must keep inputs private.

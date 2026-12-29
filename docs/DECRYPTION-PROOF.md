# Authorised decryption proof — treaty 1 (BSC testnet)

**Result: PASS (2026-12-29, ~17:32 WAT / 16:32 UTC, BSC testnet block 151,334,097).**
Every authorised role user-decrypted its own encrypted values from the live
contract through the Zama testnet relayer, and every decrypted value matches
the public demo terms in `deployment-bsc-testnet.json` after demo claim 1
settled. Four unauthorised decrypt attempts (competing reinsurer, fresh
stranger, cedent reaching for a reinsurer's share) were all denied.
No transaction was sent and no funds moved; decryption is read-only.

- Contract: `0x10b28B3D4eF0938e27DC855E68B58494CF727992` (BSC testnet, chain 97)
- Treaty 1 status on-chain: Placed (2); claim 1 settled, document hash
  `0x51b7057e0739ebb28850c28ed4ea04e70d84adddd7e3ce2f1c885345a561513f`
- Script: `scripts/decrypt-proof.mjs` — reproduce with `node scripts/decrypt-proof.mjs`
  (needs the disposable demo role keys in the git-ignored `.env` /
  `.layerline-seed-wallets.json`; keys are used locally to sign permits and
  are never printed or sent anywhere)
- SDK: `@fhevm/sdk@0.14.10` (`@fhevm/sdk/viem` + `@fhevm/sdk/chains` BSC
  testnet preset), viem 2.58.15, Node. Amounts are cUSDCMock base units
  (6 decimals), so 600,000,000 = $600.

## How it works

1. Read ciphertext handles from the contract (`treatyTerms`, `positionOf`,
   `claimOf`, `claimPaymentOf`, `solvencyBit`, `placementBit`).
2. Per role: `generateTransportKeyPair()` +
   `signLegacyDecryptionPermit({ contractAddresses: [Layerline],
   durationSeconds: 86400, signerAddress, signer, transportKeyPair })`.
3. `decryptValues({ encryptedValues, contractAddress, transportKeyPair,
   signedPermit })` against the Zama testnet relayer (fresh SDK client per
   attempt; FHE key/CRS verification reads Sepolia because BSC testnet has
   no KMSGeneration contract — all Layerline state and permits are chain 97).
4. Assert each clear value equals the expected public demo value; the
   script exits non-zero on any mismatch or on any unauthorised success.

Relayer `USER_DECRYPT` jobs in this run (all succeeded on attempt 1):
cedent `bb870064-4193-4765-a1a1-af81f3c5948c` (13 values, 21.9s),
reinsurer A `b337b5a9-f12d-4bed-8178-41966ca2f077` (5 values, 4.7s),
reinsurer B `afbb119c-266f-4646-b05d-ee9028d8f54e` (5 values, 3.8s),
reinsurer C `c7d05009-3434-4d3e-93d4-26f8cb45c0d0` (5 values, 3.9s),
auditor `57a004d8-18f7-450e-beca-8bb81886c9f5` (1 value, 2.9s).
The public placement bit also public-decrypted to `true`
(job `da557386-2f2b-4ac6-a6ff-2efecc6494f4`, handle
`0xf3b512b20ce2e5734ec13a825dc697c335757ff1c7ff00000000000000610000`).

## Decrypted values (29/29 match expected)

Reading guide: retention $250, layer limit $1,000, aggregate limit $1,500;
claim 1 was $850, so recovery = min(850 − 250, 1,000, remaining) = $600,
split 50/30/20 = $300/$180/$120; remaining aggregate and total collateral
both erode $1,500 → $900; reinstatement premium is 10% of recovery = $60,
split $30/$18/$12. Collateral after payment: A $750→$450, B $450→$270,
C $300→$180.

### cedent

| Value | Decrypted | Handle |
|---|---|---|
| `treatyTerms.retention` | 250,000,000 base units ($250) | `0xfc1ea3b36f5f60ec95629b03caf32a36d49402facc0000000000000000610500` |
| `treatyTerms.layerLimit` | 1,000,000,000 base units ($1,000) | `0xdc904dbcc0ffefc483e440785360cae728036685fa0000000000000000610500` |
| `treatyTerms.aggregateLimit` | 1,500,000,000 base units ($1,500) | `0x2c5388f565f1532baa5251bf632b730a23665857620000000000000000610500` |
| `treatyTerms.remainingAggregateLimit` | 900,000,000 base units ($900) | `0x43ffac4c09c864448cf589b35131c2c6fed84880a8ff00000000000000610500` |
| `treatyTerms.reinstatementPremiumBps` | 1,000 bps | `0x14bc9fd78e5d832f8dc998ac87760f0940561bd0f40000000000000000610300` |
| `treatyTerms.totalCollateral` | 900,000,000 base units ($900) | `0x1aeaa7721bda674b6a076a0ff2894ba24fed1d5f33ff00000000000000610500` |
| `treatyTerms.totalRecoveries` | 600,000,000 base units ($600) | `0x8dddaf6f900eb0cc7696311c6ba4b5a37542ca78a6ff00000000000000610500` |
| `treatyTerms.premiumOwed` | 60,000,000 base units ($60) | `0x3bb9582d71da5e6fbc8909ef224e6c10f4f4d5b790ff00000000000000610500` |
| `claim.claimAmount` | 850,000,000 base units ($850) | `0x648ab710b49c36c10d4fd8fda0c3172e9a4c541c4f0000000000000000610500` |
| `claim.intendedRecovery` | 600,000,000 base units ($600) | `0x283863adb7ea5e280b53160878b85a49d0f336c942ff00000000000000610500` |
| `claim.actualRecovery` | 600,000,000 base units ($600) | `0x81c62f3aa89ffe49a4aa625a04fef28d05d5fbb3fbff00000000000000610500` |
| `claim.recovery` | 600,000,000 base units ($600) | `0xd58b363ead6a005168a9ec831ff55896315e576ed8ff00000000000000610500` |
| `claim.reinstatementPremium` | 60,000,000 base units ($60) | `0x50d98b853fc9e46e8afc22c0275e843261b53800b0ff00000000000000610500` |

### reinsurerA

| Value | Decrypted | Handle |
|---|---|---|
| `position.shareBps` | 5,000 bps | `0x6d25aec6cf5a44eea65c96f8df966e0a3ab24708650000000000000000610300` |
| `position.collateral` | 450,000,000 base units ($450) | `0x21234c8fbce4d0643d5a3124aa9d45f6cf62007a75ff00000000000000610500` |
| `position.paidLosses` | 300,000,000 base units ($300) | `0x770b9fdae7540e2d36105ef44ae519520674816f03ff00000000000000610500` |
| `position.premiumReceivable` | 30,000,000 base units ($30) | `0xb8fca3e3b130ebd9d2ce998374d3c1be76d34deb2fff00000000000000610500` |
| `claimPaymentOf(claim1)` | 300,000,000 base units ($300) | `0x841e220c564dbadd5e1aa9bb366f9d13bd5e3ac3e0ff00000000000000610500` |

### reinsurerB

| Value | Decrypted | Handle |
|---|---|---|
| `position.shareBps` | 3,000 bps | `0x32b8c22d95afaee200a609e5b3c8f5c6dcc096c1af0000000000000000610300` |
| `position.collateral` | 270,000,000 base units ($270) | `0x77f972a3def3debbd891ec11245e0fe22c24539034ff00000000000000610500` |
| `position.paidLosses` | 180,000,000 base units ($180) | `0xa4152291eb523e630e98a75cf80df978cac397faceff00000000000000610500` |
| `position.premiumReceivable` | 18,000,000 base units ($18) | `0xa50483dee986e094107cb3fde4528bdc8b74904e96ff00000000000000610500` |
| `claimPaymentOf(claim1)` | 180,000,000 base units ($180) | `0xb037f621991297433ee81e4df035bd66722b7a76a7ff00000000000000610500` |

### reinsurerC

| Value | Decrypted | Handle |
|---|---|---|
| `position.shareBps` | 2,000 bps | `0xa64243d5e24366d54a6c5902a2b732141365b9fd620000000000000000610300` |
| `position.collateral` | 180,000,000 base units ($180) | `0x5d10d7bd6b9830671548c7a78c7fe85a13166be435ff00000000000000610500` |
| `position.paidLosses` | 120,000,000 base units ($120) | `0x120cc275915c66bdaee7de4ebc9e4e632aeed76128ff00000000000000610500` |
| `position.premiumReceivable` | 12,000,000 base units ($12) | `0xabdf4240360ab125185bb2b80534f00d27b1d6d5ecff00000000000000610500` |
| `claimPaymentOf(claim1)` | 120,000,000 base units ($120) | `0x5048a7223a97030589cf9b3b0f18babd5b34360db0ff00000000000000610500` |

### auditor

| Value | Decrypted | Handle |
|---|---|---|
| `solvencyBit` | true | `0x453c902ecc5e7b195665305b8030906f7377afca1dff00000000000000610000` |

## Denial proof (4/4 denied)

Each attempt signed a valid permit for the *attacking* account and called
the same `decryptValue` path; the SDK's ACL check against the on-chain
FHE ACL refused before any clear value was produced
(`AclUserDecryptionError: User <address> is not authorized to decrypt
handle …`, ~0.5s each). Note honestly: this proves denial at the
SDK/on-chain-ACL layer; we did not bypass the SDK to force a raw relayer
request, so relayer/KMS-side refusal of a hand-crafted request was not
separately exercised.

| Attempt | Handle | Result |
|---|---|---|
| Reinsurer A (`0x4860cab9066aF6d77A45a0aC3F847Eb0c67e28Fb`) → reinsurer B shareBps | `0x32b8c22d95afaee200a609e5b3c8f5c6dcc096c1af0000000000000000610300` | Denied |
| Reinsurer A → reinsurer B collateral | `0x77f972a3def3debbd891ec11245e0fe22c24539034ff00000000000000610500` | Denied |
| Fresh stranger (`0xcDc335f2B760e2Ea2139BF7b8fFCCb924773143d`, generated in memory for this run, never saved) → cedent retention | `0xfc1ea3b36f5f60ec95629b03caf32a36d49402facc0000000000000000610500` | Denied |
| Cedent (`0x8Bab62A169Dbebc4Fb18A1c9484145a2BC32cadE`) → reinsurer B shareBps | `0x32b8c22d95afaee200a609e5b3c8f5c6dcc096c1af0000000000000000610300` | Denied |

## Browser (CDN) path — status

This proof is the Node SDK path. The browser path in `app/live.js`
(`getPermit` / `decryptUser`) uses the same SDK calls —
`generateTransportKeyPair`, `signLegacyDecryptionPermit` (same contract
scope and 86,400s duration), then `decryptValue` per handle — with the
SDK and viem loaded lazily from pinned CDN builds
(`@fhevm/sdk@0.14.10`, `viem@2.58.15`, jsDelivr import map with esm.sh
fallback). One real difference matters: in the browser the permit is
signed by the injected wallet, so passing the account *address* to viem
is correct there. In Node that same address form makes viem ask the RPC
node to sign (`eth_signTypedData_v4`, unavailable on public BSC testnet
RPCs — this was the first run's failure), so the Node script wraps the
local account and signs locally instead. A live in-browser decrypt with
an authorised demo wallet imported into a browser wallet has **not** yet
been demonstrated; that remains the open judge-path item, and nothing
here should be read as claiming it.

## Honest limits

- Demo terms are public constants by design so judges can check decryption
  against known inputs; a real treaty would keep them private. What is
  proven is that the on-chain ciphertexts decrypt, for authorised roles
  only, to exactly those terms and to the correctly computed settlement.
- Participant addresses, timing and handles are public; FHE hides amounts,
  not metadata.
- Testnet only. No mainnet, no real funds, no submission was made by this
  proof.

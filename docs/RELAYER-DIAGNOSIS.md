# Zama relayer diagnosis — 2026-12-29

## Short answer

The Layerline config is **correct**. The blocker on 2026-12-28/29 was the
Zama testnet relayer's `POST /v2/input-proof` path not answering (no
response headers, no queued-job event) for long stretches, while
`GET /v2/keyurl` answered in about a second. It is **not** an API-key,
preset, chain-ID, contract-address, SDK-version, or Node-vs-browser
problem.

As of the probes below (2026-12-29, about 09:38–09:40 UTC) the relayer
is answering again: a real BSC-testnet encryption through the exact
seed-script setup succeeded in 26.7 seconds. **Next action: re-run the
seed promptly while it is responsive** (see "What to do next"). No
change to `scripts/seed-bsc-testnet.ts` was made or is needed.

**Outcome (2026-12-29, same morning):** the seed was re-run promptly with
`LAYERLINE_SEED_RELAYER_TIMEOUT_MS=300000` and completed end to end —
treaty 1 created, placed, demo claim 1 settled, premium shares recorded
(34 recorded transactions, all receipts re-verified; see
`docs/BSC-TESTNET-SEEDING.md` and `docs/deployment-bsc-testnet.json`).
This confirms the diagnosis: no config change was needed.

## What the code does (inspected)

- Contract `contracts/Layerline.sol` inherits `ZamaBscConfig` from
  `@fhevm/solidity` 0.14.9. On chain 97 that sets ACL
  `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36`, coprocessor
  `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08`, KMS verifier
  `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB`.
- Seed script uses `@fhevm/sdk` 0.14.10, the `bscTestnet` preset from
  `@fhevm/sdk/chains`, `createFhevmClient` from `@fhevm/sdk/viem`,
  single-thread runtime, and a Sepolia `keyVerification` client
  (read-only; chain 97 has no KMSGeneration contract, so the FHE public
  key/CRS are verified against Sepolia — same testnet gateway/relayer).
  All transactions stay on BSC testnet chain 97.
- The installed preset (`node_modules/@fhevm/sdk`, chain definition
  `bscTestnet`) is: chain id 97, relayer
  `https://relayer.testnet.zama.org`, gateway id 10901 (decryption
  `0x5D8BD78e2ea6bbE41f26dFe9fdaEAa349e077478`, input verification
  `0x483b9dE06E4E4C7D35CCf5837A1668487406D955`), ACL/input verifier
  (`0xDd378841F0125656b97818d9d371e1027Df4c424`)/KMS verifier/protocol
  config (`0xC320dd3d4e15D8E4c20dff42fE09Aa936A88b3ED`) addresses as
  above. Sepolia and Polygon Amoy presets point at the same testnet
  relayer and gateway 10901; BSC/Ethereum mainnet presets point at
  `https://relayer.mainnet.zama.org` with gateway 261131 — not usable
  for chain 97.
- No `auth`/API key is set, and no relayer URL is overridden. That is
  correct for testnet (below).
- Node fetch is given a one-hour headers/body timeout (proxy-aware via
  `HTTPS_PROXY`), matching the one-hour SDK relayer timeout, so Node's
  default five-minute headers timeout is not the cause.
- Read-only on-chain check 2026-12-29: RPC reports chain 97; code
  exists at Layerline `0x10b28B3D4eF0938e27DC855E68B58494CF727992`,
  the ACL, input verifier, KMS verifier, protocol config, coprocessor
  and cUSDCMock `0xbD875FBC6048461f703691793049Da082CeF9e78` addresses
  (170-byte proxies for the Zama contracts).

## Checked against official docs and other BSC submissions

- **API key: not needed on testnet.** Zama's SDK configuration guide
  says the shared testnet relayer needs no API key and presets like
  `sepolia`, `polygonAmoy` and `bscTestnet` (chain 97) work as-is with
  `auth` unset; only the hosted mainnet relayer requires a key
  (`x-api-key` header). The relayer-API-keys guide says the same:
  mainnet only, Sepolia testnet is open.
  - https://raw.githubusercontent.com/zama-ai/sdk/main/docs/gitbook/src/guides/configuration.md
  - https://raw.githubusercontent.com/zama-ai/sdk/beta/docs/gitbook/src/guides/relayer-api-keys.md
  - Note: the installed SDK's type comments say Zama's hosted relayer
    accepts only `ApiKeyHeader` auth — that describes the *form* of
    auth where a key is required (mainnet), not a testnet requirement.
    A missing key would also fail fast with 401/403, not hang with no
    headers; `keyurl` succeeding without a key confirms this.
- **Preset/relayer/gateway:** the same guide lists `bscTestnet` = 97
  and relayer data coming from the preset. The official Hardhat
  template uses Hardhat 3 + `@fhevm/hardhat-plugin-v3`, and its plugin
  encryption/decryption only works on development networks, so a real
  network must go through the SDK + relayer exactly as the seed does.
  - https://github.com/zama-ai/fhevm-hardhat-template
- **SDK version:** `@fhevm/sdk` 0.14.10 is the current `next` dist-tag
  and the newest 0.14 release (npm `latest` is still 0.13.9 — do not
  downgrade; BSC testnet support landed in the 0.14 line).
  `@fhevm/solidity` 0.14.9 matches the template/other submissions.
- **Node vs browser:** both are officially supported (`node()` /
  `web()` transports; the seed uses the lower-level `@fhevm/sdk` viem
  client in Node). Browser would hit the same relayer queue and would
  not fix a relayer-side hang.
- **Other BNB-hackathon BSC submissions used the identical setup and
  it worked** on 2026-12-16 to 2026-12-22: `bscTestnet` preset,
  `https://relayer.testnet.zama.org`, no API key, Sepolia
  `keyVerification`, `@fhevm/sdk` 0.14.9/0.14.10, encryption taking
  roughly 12–45 seconds. Examples:
  - https://github.com/vunguyet/confidential-agent-treasury
    (live loop 2026-12-16, Node script, Sepolia key verification)
  - https://github.com/kangpenyet3/sealedbid-bsc
    (end-to-end verified 2026-12-17, `ZamaBscConfig`)
  - https://github.com/GoJackzi/sealed-giving
    (deployed 2026-12-17; same pinned stack, Sepolia keyVerification)
  - https://github.com/andiPangeranm142/sealed-bureau
    (relayer encryption 24–32s in spike)
  - https://github.com/BlockchainNooberz/paidonproof
    (live flow 2026-12-21, `@fhevm/sdk@0.14.10` browser)
- **Status page:** Zama lists "Delayed decryption on BNB testnet"
  (2026-12-24, resolved 2026-12-25) and earlier testnet-relayer
  incidents (2026-12-08/09), but **no incident for 2026-12-28/29** —
  so this looks like an unreported degradation/queue backlog rather
  than a declared outage.
  - https://status.zama.org/incidents
- **Alternative endpoint:** there is no second public testnet relayer
  URL in the docs or presets; Sepolia/Amoy/BSC-testnet all share
  `relayer.testnet.zama.org`. The mainnet relayer needs an API key and
  serves gateway 261131, so it cannot make proofs for chain 97.
- **Self-host / mock:** self-hosting the relayer is by contacting
  Zama (support@zama.ai) and a relayer needs funds on the Gateway
  chain — not a practical hackathon fallback. The `cleartext()` mock
  transport is local-development only (plaintext, no KMS/gateway, needs
  a cleartext executor chain); its proofs would not verify on BSC
  testnet, so it cannot seed the real treaty. It remains useful only
  for local tests, which already pass.
  - https://raw.githubusercontent.com/zama-ai/sdk/main/docs/gitbook/src/reference/sdk/RelayerCleartext.md
  - https://raw.githubusercontent.com/zama-ai/sdk/main/examples/react-wagmi/README.md

## Probes run 2026-12-29 (~09:38–09:40 UTC, bounded, no transactions)

New probe script: `scripts/probe-relayer.mjs`
(`keyurl` | `badpost` | `encrypt-bsc` | `encrypt-sepolia` modes).
This VM reaches the internet through `HTTPS_PROXY`; direct egress
fails immediately (`ERR_SSL_WRONG_VERSION_NUMBER`), so all probes used
the same proxy dispatcher as the seed script.

| Probe | Result |
|---|---|
| `GET /v2/keyurl` | HTTP 200 in 1.3s |
| `POST /v2/input-proof` (invalid payload, 30s cap) | no response in 30s |
| `GET /` and `GET /v2/nope-probe` | HTTP 404 in 0.5–1.3s |
| `POST /v2/public-decrypt` (invalid) | HTTP 400 in 6.6s |
| `GET /v2/input-proof` | HTTP 405 in 1.2s |
| `POST /v2/input-proof` (empty JSON) | HTTP 400 `missing_fields` in 21.3s |
| `POST /v2/input-proof` (invalid payload, repeat) | HTTP 202 `queued` in 0.8s |
| **Real `encryptValue` uint64, BSC preset + Sepolia keyVerification, Layerline contract/cedent addresses** | **queued at 23.9s, succeeded at 26.0s, done in 26.7s** (proof discarded, nothing submitted) |

Reading: the POST path was answering validation errors very slowly
(7–21s) and then recovered to sub-second queueing; a real encryption
then completed at normal speed. That matches a relayer-side
queue/degradation that has now cleared, not a client config error —
the same client, proxy, preset and addresses both hung (2026-12-28/29
morning, per `docs/BSC-TESTNET-SEEDING.md`) and succeeded (above).

## What to do next

1. Re-run the seed now while the relayer is responsive. It is
   resumable and skips deployment/gas funding. Consider a shorter
   per-request timeout so a relapse fails in minutes, not hours, e.g.
   `LAYERLINE_SEED_RELAYER_TIMEOUT_MS=300000` (5 minutes; normal
   encryption is under a minute). Watch for the
   `INPUT_PROOF queued` progress line — once queued, it is working.
2. If it hangs again with no `queued` event for more than a few
   minutes, stop and retry later rather than stacking 5 × 1-hour
   attempts; check https://status.zama.org/incidents first. Use
   `node scripts/probe-relayer.mjs encrypt-bsc 150000` as a cheap
   health check before a full seed run.
3. If the hang returns for hours, report it to Zama (status page /
   support@zama.ai / hackathon channel) with: timestamps, chain 97,
   `POST https://relayer.testnet.zama.org/v2/input-proof` returning no
   headers/no queued event while `GET /v2/keyurl` returns 200 in ~1s,
   `@fhevm/sdk` 0.14.10, and any request/job IDs from probe responses.
4. Do not add an API key, switch to the mainnet relayer, downgrade the
   SDK, or move encryption to the browser to "fix" this — none of
   those address the observed failure.

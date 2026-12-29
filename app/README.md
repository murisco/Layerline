# Layerline — judge-path front end

Confidential excess-of-loss reinsurance settlement (Zama FHE, BSC testnet
chain 97). Live contract:
`0x10b28B3D4eF0938e27DC855E68B58494CF727992`, confidential token cUSDCMock
`0xbD875FBC6048461f703691793049Da082CeF9e78`.

## Files

- `index.html` — live contract section, no-wallet tour (roles, privacy
  matrix, settlement walkthrough), proof/honest status, how it works
- `live.js` — wallet (injected EIP-1193), chain-97 switch/add, contract
  reads, treaty/claim lookup, ciphertext handles, Zama encrypt/decrypt,
  role-gated treaty actions, create-treaty form, activity log
- `app.js` — tour only: role views, layer maths, simulated decrypt
- `styles.css` — responsive, accessible styling (no web fonts)

## How the wiring works

- **Reads need no wallet and no CDN.** `live.js` talks JSON-RPC directly to
  public BSC testnet endpoints (with fallbacks) using a small hand-rolled
  ABI codec. Function selectors were computed from the deployed ABI and the
  encoder was verified byte-for-byte against viem.
- **Wallet** is injected EIP-1193 only (MetaMask, Rabby, Trust, OKX…):
  connect, switch/add BSC testnet, disconnect (with permission revoke where
  supported), wrong-network blocking, account/chain change listeners.
- **Encrypt/decrypt** lazy-loads `@fhevm/sdk@0.14.10` (`/viem`, `/chains`)
  and `viem@2.58.15` from CDN via the import map in `index.html`
  (jsDelivr first, esm.sh fallback), only when pressed. Same pattern as the
  seed script: BSC testnet FHEVM preset, Sepolia key verification
  (read-only), fresh client per relayer attempt. User decrypt signs a
  legacy decryption permit with the wallet; placement/settled bits use
  public decrypt. If the CDN or relayer fails, the page shows the real
  error — never a fake success.
- **Writes** are role-gated and explained before the wallet opens: create
  treaty (4 encrypted terms), submit share, set operator + submit
  collateral (with the ERC-7984 unlimited-amount warning), submit/finalise
  placement, calculate claim, settle share, finalise claim, record premium
  share, close treaty. Receipts are polled and linked to BscScan; reverts
  and pending states are reported as-is.

## Run it

Serve the folder (module scripts + import map need http, not `file://`):

```sh
python3 -m http.server 8000 --directory .
# then visit http://localhost:8000
```

## Honest status

The contract is deployed on BSC testnet and **demo treaty 1 is seeded,
placed and claim-settled** (2026-12-29, after the Zama testnet relayer
recovered from `input-proof` timeouts; hashes in
`../docs/deployment-bsc-testnet.json`). The page reads the real treaty
count and treaty 1 state live. Live decrypt of treaty amounts still needs
an authorised demo wallet in the browser — the calls are wired, that
in-browser proof has not been demonstrated yet, and amounts stay encrypted
on-chain until then. Demo inputs are public constants in the deployment
record.

Auditor scope in the deployed contract is the solvency bit only (not the
amounts); the privacy matrix and tour say so. Tour names/amounts
(LL-2026-001, $10m xs $5m, A 40% / B 35% / C 25%, $8.4m loss → $3.4m
payout) are fictional and labelled as a simulation wherever they appear.

Testnet only. No mainnet, no real funds.

/* Layerline live wiring — BSC testnet (chain 97) + Zama FHE relayer.
 *
 * Design rules:
 * - Contract reads use plain JSON-RPC fetch with a hand-rolled ABI codec, so
 *   the judge path works with no wallet and no CDN.
 * - Wallet actions use injected EIP-1193 only. No WalletConnect, no keys.
 * - Zama SDK (@fhevm/sdk/viem) + viem load lazily from CDN via the import
 *   map in index.html, only when encrypt/decrypt is pressed. If the CDN or
 *   the relayer fails, the page says so plainly — never a fake success.
 * - Testnet only. Every write is explained before the wallet opens.
 */

const CONFIG = {
  chainId: 97,
  chainIdHex: "0x61",
  chainName: "BNB Smart Chain Testnet",
  nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
  rpcUrls: [
    "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
    "https://data-seed-prebsc-2-s1.bnbchain.org:8545",
    "https://bsc-testnet-rpc.publicnode.com",
  ],
  sepoliaRpc: "https://ethereum-sepolia-rpc.publicnode.com",
  explorer: "https://testnet.bscscan.com",
  layerline: "0x10b28B3D4eF0938e27DC855E68B58494CF727992",
  token: "0xbD875FBC6048461f703691793049Da082CeF9e78", // cUSDCMock, 6 decimals
  tokenDecimals: 6,
  relayerTimeoutMs: 240_000,
};

/* Function selectors, computed from the deployed contract ABI.
   externalEuint64 / externalEuint16 / euint* / ebool are bytes32 on the wire. */
const SEL = {
  nextTreatyId: "0xf4e93564",
  token: "0xfc0c546a",
  treatyParties: "0x2caf2b5e",
  reinsurersOf: "0x6a401062",
  treatyTerms: "0xa31ee41d",
  placementBit: "0xeb0eeeb3",
  solvencyBit: "0xd101ab37",
  positionOf: "0x7d40576f",
  claimOf: "0xd12726f2",
  claimPaymentOf: "0x25ea5ab5",
  createTreaty: "0xebe3e6a6",
  submitShare: "0xbee1f759",
  submitCollateral: "0x36a1832c",
  submitPlacement: "0xa86d138b",
  finalisePlacement: "0x0dec1390",
  calculateClaim: "0x0cc71ab2",
  settleClaimShare: "0x93381a35",
  finaliseClaim: "0xbac2fdeb",
  recordPremiumShare: "0xd7e3df4a",
  closeTreaty: "0xe211af1f",
  isOperator: "0xb6363cf2",
  setOperator: "0xd4febb96",
};

const STATUS = ["Draft", "Placement submitted", "Placed", "Closed"];
const ZERO_HANDLE = "0x" + "0".repeat(64);

const state = {
  account: null,
  chainId: null,
  treatyCount: null,
  treaty: null, // {id, cedent, adjuster, auditor, status, reinsurers[]}
  claim: null,
  busy: false,
  permit: null, // {account, transportKeyPair, signedPermit} in-memory only
};

/* ---------------- small helpers ---------------- */
const $ = (id) => document.getElementById(id);
const short = (a) => (a && a.length > 14 ? a.slice(0, 8) + "…" + a.slice(-6) : a || "—");
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test((a || "").trim());
const sameAddr = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function log(message, kind = "info") {
  const list = $("live-log");
  if (!list) return;
  const li = document.createElement("li");
  li.className = "log-" + kind;
  const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  li.innerHTML = `<span class="log-time">${esc(time)}</span> ${message}`;
  list.prepend(li);
  while (list.children.length > 30) list.lastChild.remove();
}

function friendlyError(err) {
  const raw = (err && (err.shortMessage || err.message)) || String(err || "Unknown error");
  if (/user rejected|denied|4001/i.test(raw)) return "You rejected the request in your wallet. Nothing was sent.";
  if (/WebAssembly|wasm-unsafe-eval|Content Security Policy|unsafe-eval/i.test(raw))
    return "Secure encryption could not start in this browser. Nothing was sent. Please refresh the page and try again.";
  if (/timeout|timed out|HeadersTimeout/i.test(raw))
    return "The Zama relayer did not answer in time (input-proof / decrypt queue). This is the known testnet blocker — no transaction was sent. Try again later.";
  if (/Failed to fetch|NetworkError|fetch failed|Load failed/i.test(raw))
    return "Network request failed. Check your connection and try again — nothing was sent.";
  if (/TreatyNotFound/i.test(raw)) return "That treaty does not exist on-chain yet.";
  /* Only show messages written for people. Browser/library errors can contain
     code details, so replace anything unrecognised with a plain message. */
  if (/^(Connect your wallet|Wrong network|Enter |Add |Adjuster|Auditor|Reinsurer|You \(the cedent\)|Reinstatement|Secure encryption|No injected wallet|Load a treaty|Unknown action)/.test(raw))
    return raw;
  return "Something went wrong. Nothing was sent. Please refresh the page and try again.";
}

/* ---------------- ABI codec (subset we need) ---------------- */
const word = (hexNoPrefix) => hexNoPrefix.padStart(64, "0");
const encUint = (v) => word(BigInt(v).toString(16));
const encAddr = (a) => word(a.toLowerCase().replace(/^0x/, ""));
const encBool = (b) => word(b ? "1" : "0");
const encBytes32 = (h) => h.toLowerCase().replace(/^0x/, "").padStart(64, "0");
function encBytesTail(hex) {
  const clean = hex.toLowerCase().replace(/^0x/, "");
  const padded = clean.padEnd(Math.ceil(clean.length / 64) * 64 || 0, "0");
  return encUint(clean.length / 2) + padded;
}
function encAddrArrayTail(addrs) {
  return encUint(addrs.length) + addrs.map(encAddr).join("");
}
/** types: uint|address|bool|bytes32|bytes|address[] */
function encodeCall(selector, types, values) {
  let head = "";
  let tail = "";
  let offset = types.length * 32;
  types.forEach((type, i) => {
    const v = values[i];
    if (type === "bytes" || type === "address[]") {
      const t = type === "bytes" ? encBytesTail(v) : encAddrArrayTail(v);
      head += encUint(offset);
      tail += t;
      offset += t.length / 2;
    } else if (type === "address") head += encAddr(v);
    else if (type === "bool") head += encBool(v);
    else if (type === "bytes32") head += encBytes32(v);
    else head += encUint(v);
  });
  return selector + head + tail;
}
const words = (hex) => {
  const clean = (hex || "0x").replace(/^0x/, "");
  const out = [];
  for (let i = 0; i + 64 <= clean.length; i += 64) out.push(clean.slice(i, i + 64));
  return out;
};
const wUint = (w) => BigInt("0x" + w);
const wAddr = (w) => "0x" + w.slice(24);
const wBool = (w) => wUint(w) !== 0n;
const wBytes32 = (w) => "0x" + w;

/* ---------------- JSON-RPC reads (no wallet, no CDN) ---------------- */
let rpcId = 0;
async function rpc(method, params) {
  let lastError = null;
  for (const url of CONFIG.rpcUrls) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12_000);
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      const json = await res.json();
      if (json.error) {
        const e = new Error(json.error.message || "RPC error");
        e.rpcError = json.error;
        throw e;
      }
      return json.result;
    } catch (err) {
      if (err.rpcError) throw err; // on-chain revert is an answer, not a transport failure
      lastError = err;
    }
  }
  throw lastError || new Error("All BSC testnet RPC endpoints failed");
}
const ethCall = (to, data) => rpc("eth_call", [{ to, data }, "latest"]);

async function refreshLive() {
  const badge = $("live-badge");
  try {
    const [nextHex, tokenHex, blockHex] = await Promise.all([
      ethCall(CONFIG.layerline, SEL.nextTreatyId),
      ethCall(CONFIG.layerline, SEL.token),
      rpc("eth_blockNumber", []),
    ]);
    const next = wUint(words(nextHex)[0]);
    const count = next - 1n;
    state.treatyCount = count;
    const tokenOnChain = wAddr(words(tokenHex)[0]);
    $("lc-count").textContent = count.toString();
    $("lc-next").textContent = next.toString();
    $("lc-block").textContent = BigInt(blockHex).toLocaleString("en-US");
    $("lc-token").textContent = sameAddr(tokenOnChain, CONFIG.token)
      ? "cUSDCMock ✓"
      : "Mismatch: " + short(tokenOnChain);
    $("proof-count").textContent =
      count === 0n ? "0 — none seeded yet" : count.toString();
    if (count === 0n) {
      badge.innerHTML = '<span class="dot dot-amber" aria-hidden="true"></span> Live · no treaty yet';
      $("live-summary").textContent =
        "The contract is deployed and answering, but zero treaties exist yet. The create-treaty form below is the same path the seed script uses.";
      $("top-bar-text").textContent =
        "Contract live on BSC testnet, zero treaties seeded yet. Testnet only, no real money.";
      $("treaty-lookup-sub").textContent =
        "Zero treaties on-chain right now, so loading ID 1 will honestly report “not found”. Create the first treaty below, or retry after seeding.";
    } else {
      badge.innerHTML = '<span class="dot" aria-hidden="true"></span> Live';
      $("live-summary").textContent =
        count.toString() + " treaty/treaties on-chain. Load one below to see its parties, status and encrypted handles.";
      $("top-bar-text").textContent =
        "Contract live on BSC testnet with " + count.toString() + " treaty/treaties. Testnet only, no real money.";
      $("treaty-lookup-sub").textContent =
        count.toString() + " treaty/treaties exist. Load one by ID — parties and status are public, amounts stay encrypted.";
    }
    log(`Live read OK: ${count} treaties, next ID ${next}, block ${BigInt(blockHex)}.`);
    return true;
  } catch (err) {
    badge.innerHTML = '<span class="dot dot-red" aria-hidden="true"></span> RPC unreachable';
    $("live-summary").textContent =
      "Could not read the contract from public BSC testnet RPCs just now: " + friendlyError(err) +
      " Press “Refresh live state” to retry. The tour below still works.";
    $("proof-count").textContent = "Could not read — retry";
    log("Live read failed: " + esc(friendlyError(err)), "error");
    return false;
  }
}

/* ---------------- wallet (EIP-1193) ---------------- */
const provider = () => window.ethereum || null;

function renderWallet(message) {
  const connected = !!state.account;
  const wrongNet = connected && state.chainId !== CONFIG.chainId;
  $("wallet-btn").textContent = connected
    ? wrongNet
      ? "Wrong network — switch"
      : short(state.account)
    : "Connect wallet";
  $("wallet-connect-2").textContent = connected ? "Wallet connected" : "Connect wallet";
  $("wallet-status").textContent = !connected
    ? "Not connected"
    : wrongNet
      ? "Connected — wrong network"
      : "Connected";
  $("wallet-account").textContent = connected ? state.account : "—";
  $("wallet-network").textContent = !connected
    ? "—"
    : state.chainId === CONFIG.chainId
      ? "BNB Smart Chain Testnet (97) ✓"
      : "Chain " + state.chainId + " — Layerline needs 97";
  if (message) $("wallet-message").textContent = message;
  renderRole();
  renderActions();
}

function roleOf(account) {
  if (!account || !state.treaty) return null;
  const t = state.treaty;
  if (sameAddr(account, t.cedent)) return "Cedent";
  if (sameAddr(account, t.adjuster)) return "Adjuster";
  if (sameAddr(account, t.auditor)) return "Auditor";
  const i = t.reinsurers.findIndex((r) => sameAddr(account, r));
  if (i >= 0) return "Reinsurer " + (i + 1) + " of " + t.reinsurers.length;
  return "Not a party to this treaty";
}
function renderRole() {
  $("wallet-role").textContent = !state.account
    ? "Connect, then load a treaty"
    : !state.treaty
      ? "Load a treaty to detect your role"
      : roleOf(state.account) + " (treaty " + state.treaty.id + ")";
}

async function refreshBalance() {
  if (!state.account) return ($("wallet-balance").textContent = "—");
  try {
    const hex = await rpc("eth_getBalance", [state.account, "latest"]);
    const wei = BigInt(hex);
    $("wallet-balance").textContent =
      (Number(wei) / 1e18).toFixed(4).replace(/0+$/, "").replace(/\.$/, "") + " tBNB" +
      (wei === 0n ? " — you need test BNB for gas (faucet)" : "");
  } catch {
    $("wallet-balance").textContent = "Could not read";
  }
}

async function switchToTestnet() {
  const p = provider();
  if (!p) throw new Error("No injected wallet found. Install MetaMask (or open this page in a wallet browser), then connect.");
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CONFIG.chainIdHex }] });
  } catch (err) {
    if (err && err.code === 4902) {
      await p.request({
        method: "wallet_addEthereumChain",
        params: [{
          chainId: CONFIG.chainIdHex,
          chainName: CONFIG.chainName,
          nativeCurrency: CONFIG.nativeCurrency,
          rpcUrls: [CONFIG.rpcUrls[0]],
          blockExplorerUrls: [CONFIG.explorer],
        }],
      });
    } else throw err;
  }
}

async function connectWallet() {
  const p = provider();
  if (!p) {
    renderWallet("No injected wallet found in this browser. Install MetaMask, or open this page inside a wallet app browser. Reading the contract and the tour need no wallet.");
    log("Connect pressed, but no injected wallet (window.ethereum) is present.", "error");
    return;
  }
  try {
    renderWallet("Opening your wallet… approve the connection request.");
    const accounts = await p.request({ method: "eth_requestAccounts" });
    state.account = accounts && accounts[0] ? accounts[0] : null;
    state.chainId = parseInt(await p.request({ method: "eth_chainId" }), 16);
    if (!state.account) throw new Error("Wallet returned no account.");
    if (state.chainId !== CONFIG.chainId) {
      renderWallet("Connected, but on chain " + state.chainId + ". Asking your wallet to switch to BSC testnet (97)…");
      await switchToTestnet();
      state.chainId = parseInt(await p.request({ method: "eth_chainId" }), 16);
    }
    renderWallet(
      state.chainId === CONFIG.chainId
        ? "Connected on BSC testnet. Load a treaty to see your role and actions."
        : "Connected, but still on chain " + state.chainId + ". Use “Switch to BSC testnet” — writes are blocked on the wrong network."
    );
    log("Wallet connected: " + esc(short(state.account)) + " on chain " + state.chainId + ".");
    await refreshBalance();
    if (state.treaty) await loadTreaty(state.treaty.id, { quiet: true });
  } catch (err) {
    renderWallet(friendlyError(err));
    log("Wallet connect failed: " + esc(friendlyError(err)), "error");
  }
}

async function disconnectWallet() {
  const p = provider();
  state.account = null;
  state.chainId = null;
  state.permit = null;
  $("wallet-balance").textContent = "—";
  let note = "Disconnected from this page. Your wallet itself is untouched.";
  if (p) {
    try {
      await p.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] });
      note = "Disconnected, and the wallet permission was revoked.";
    } catch {
      note = "Disconnected from this page. (This wallet does not support permission revoke, so it may still list this site as connected — remove it in the wallet if you want.)";
    }
  }
  renderWallet(note);
  log("Wallet disconnected.");
}

function requireWallet(actionLabel) {
  if (!state.account) throw new Error("Connect your wallet first — " + actionLabel + " needs your address.");
  if (state.chainId !== CONFIG.chainId)
    throw new Error("Wrong network: you are on chain " + state.chainId + ", Layerline is on BSC testnet (97). Press “Switch to BSC testnet” first. Nothing was sent.");
}

/* ---------------- treaty / claim reads ---------------- */
async function loadTreaty(id, opts = {}) {
  id = BigInt(id);
  if (!opts.quiet) $("treaty-message").textContent = "Loading treaty " + id + " from chain 97…";
  try {
    const partiesHex = await ethCall(CONFIG.layerline, encodeCall(SEL.treatyParties, ["uint"], [id]));
    const pw = words(partiesHex);
    if (pw.length < 4) throw new Error("Treaty " + id + " does not exist on-chain yet (empty response).");
    const [cedent, adjuster, auditor] = [wAddr(pw[0]), wAddr(pw[1]), wAddr(pw[2])];
    const status = Number(wUint(pw[3]));
    if (/^0x0{40}$/.test(cedent)) throw new Error("Treaty " + id + " does not exist on-chain yet.");
    const reinsHex = await ethCall(CONFIG.layerline, encodeCall(SEL.reinsurersOf, ["uint"], [id]));
    const rw = words(reinsHex);
    const len = Number(wUint(rw[1] || "0"));
    const reinsurers = rw.slice(2, 2 + len).map(wAddr);
    state.treaty = { id: id.toString(), cedent, adjuster, auditor, status, reinsurers };
    $("treaty-message").textContent =
      "Treaty " + id + " loaded: " + STATUS[status] + ", " + reinsurers.length + " reinsurers. Amounts below are encrypted handles.";
    renderTreaty();
    renderRole();
    renderActions();
    await loadHandles();
    log("Treaty " + id + " loaded (" + STATUS[status] + ").");
  } catch (err) {
    state.treaty = null;
    const msg = /revert/i.test(err.message || "")
      ? "Treaty " + id + " does not exist on-chain yet. " +
        (state.treatyCount === 0n
          ? "The contract currently has zero treaties."
          : "Check the ID against the treaty count above.")
      : friendlyError(err);
    $("treaty-message").textContent = msg;
    $("treaty-result").innerHTML = "";
    $("handles-result").innerHTML =
      '<p class="empty-state">No treaty loaded. ' + esc(msg) + "</p>";
    renderRole();
    renderActions();
    log("Load treaty " + id + " failed: " + esc(msg), "error");
  }
}

function partyRow(label, addr) {
  const you = sameAddr(addr, state.account) ? ' <span class="badge badge-live">you</span>' : "";
  return `<div><dt>${esc(label)}</dt><dd class="mono break"><a href="${CONFIG.explorer}/address/${esc(addr)}" target="_blank" rel="noopener noreferrer">${esc(addr)}</a>${you}</dd></div>`;
}
function renderTreaty() {
  const t = state.treaty;
  if (!t) return ($("treaty-result").innerHTML = "");
  $("treaty-result").innerHTML = `
    <dl class="field-list compact">
      <div><dt>Treaty</dt><dd>#${esc(t.id)} · ${esc(STATUS[t.status] || t.status)}</dd></div>
      ${partyRow("Cedent", t.cedent)}
      ${partyRow("Adjuster", t.adjuster)}
      ${partyRow("Auditor", t.auditor)}
      ${t.reinsurers.map((r, i) => partyRow("Reinsurer " + (i + 1), r)).join("")}
    </dl>`;
}

const TERM_FIELDS = [
  ["Retention", "uint64", "Cedent"],
  ["Layer limit", "uint64", "Cedent"],
  ["Aggregate limit", "uint64", "Cedent"],
  ["Remaining aggregate limit", "uint64", "Cedent"],
  ["Reinstatement premium (bps)", "uint16", "Cedent"],
  ["Total collateral", "uint64", "Cedent"],
  ["Total recoveries", "uint64", "Cedent"],
  ["Premium owed", "uint64", "Cedent"],
];

function handleRow(label, handle, kind, who) {
  const zero = !handle || handle === ZERO_HANDLE;
  const btn = zero
    ? `<button class="btn btn-ghost btn-small" type="button" data-decrypt-none="${esc(label)}">Not set yet</button>`
    : kind === "public"
      ? `<button class="btn btn-ghost btn-small" type="button" data-decrypt-public="${esc(handle)}" data-label="${esc(label)}" data-kind="${esc(kind)}">Public decrypt</button>`
      : `<button class="btn btn-ghost btn-small" type="button" data-decrypt-user="${esc(handle)}" data-label="${esc(label)}" data-kind="${esc(kind)}">Decrypt as me</button>`;
  return `<div class="handle-row">
    <div class="handle-meta"><strong>${esc(label)}</strong><span>Decryptable by: ${esc(who)}</span>
    <code class="mono break">${zero ? "— (zero handle: not set yet)" : esc(handle)}</code></div>
    <div class="handle-action">${btn}<p class="handle-result" role="status" aria-live="polite"></p></div>
  </div>`;
}

async function loadHandles() {
  const t = state.treaty;
  if (!t) return;
  const box = $("handles-result");
  box.innerHTML = '<p class="empty-state">Reading encrypted handles from chain 97…</p>';
  try {
    const [termsHex, placementHex, solvencyHex] = await Promise.all([
      ethCall(CONFIG.layerline, encodeCall(SEL.treatyTerms, ["uint"], [t.id])),
      ethCall(CONFIG.layerline, encodeCall(SEL.placementBit, ["uint"], [t.id])),
      ethCall(CONFIG.layerline, encodeCall(SEL.solvencyBit, ["uint"], [t.id])),
    ]);
    const tw = words(termsHex);
    let html = "<h4>Treaty terms</h4>" +
      TERM_FIELDS.map(([label, kind, who], i) => handleRow(label, wBytes32(tw[i]), kind, who)).join("");
    html += "<h4>Compliance bits</h4>" +
      handleRow("Placement bit (shares = 100% & collateral ≥ limit)", wBytes32(words(placementHex)[0]), "public", "Everyone (public by design)") +
      handleRow("Solvency bit (collateral ≥ remaining limit)", wBytes32(words(solvencyHex)[0]), "bool", "Auditor");

    const me = t.reinsurers.find((r) => sameAddr(r, state.account));
    if (me) {
      const posHex = await ethCall(CONFIG.layerline, encodeCall(SEL.positionOf, ["uint", "address"], [t.id, me]));
      const pw = words(posHex);
      html += "<h4>Your reinsurer position</h4>" +
        `<p class="card-sub">Share submitted: ${wBool(pw[1]) ? "yes" : "no"} · Collateral submitted: ${wBool(pw[2]) ? "yes" : "no"}</p>` +
        handleRow("My share (bps)", wBytes32(pw[3]), "uint16", "You") +
        handleRow("My collateral", wBytes32(pw[4]), "uint64", "You") +
        handleRow("My paid losses", wBytes32(pw[5]), "uint64", "You") +
        handleRow("My premium receivable", wBytes32(pw[6]), "uint64", "You");
    } else {
      html += '<p class="fineprint">Connect as a reinsurer on this treaty to see your own position handles here.</p>';
    }
    if (state.claim && state.claim.treatyId === t.id) html += claimHandlesHtml(state.claim);
    box.innerHTML = html;
    wireDecryptButtons(box);
  } catch (err) {
    box.innerHTML = '<p class="empty-state">Could not read handles: ' + esc(friendlyError(err)) + "</p>";
  }
}

function claimHandlesHtml(c) {
  return "<h4>Claim " + esc(c.claimId) + (c.settled ? " · settled" : " · not settled") + "</h4>" +
    `<p class="card-sub">Document hash: <code class="mono break">${esc(c.documentHash)}</code></p>` +
    handleRow("Claim amount", c.claimAmount, "uint64", "Cedent & adjuster") +
    handleRow("Intended recovery", c.intendedRecovery, "uint64", "Cedent") +
    handleRow("Actual recovery", c.actualRecovery, "uint64", "Cedent") +
    handleRow("Recovery transferred", c.recovery, "uint64", "Cedent") +
    handleRow("Reinstatement premium", c.reinstatementPremium, "uint64", "Cedent") +
    handleRow("Settled bit", c.settledBit, "public", "Everyone (public by design)") +
    (c.myPayment
      ? handleRow("My claim payment", c.myPayment, "uint64", "You (reinsurer)")
      : "");
}

async function loadClaim() {
  if (!state.treaty) {
    $("treaty-message").textContent = "Load a treaty first, then load a claim on it.";
    return;
  }
  const claimId = $("claim-id").value || "1";
  $("treaty-message").textContent = "Loading claim " + claimId + "…";
  try {
    const hex = await ethCall(CONFIG.layerline, encodeCall(SEL.claimOf, ["uint", "uint"], [state.treaty.id, claimId]));
    const w = words(hex);
    const c = {
      treatyId: state.treaty.id, claimId,
      settled: wBool(w[0]), documentHash: wBytes32(w[1]),
      claimAmount: wBytes32(w[2]), intendedRecovery: wBytes32(w[3]),
      actualRecovery: wBytes32(w[4]), recovery: wBytes32(w[5]),
      reinstatementPremium: wBytes32(w[6]), settledBit: wBytes32(w[7]),
      myPayment: null,
    };
    if (c.documentHash === ZERO_HANDLE && c.claimAmount === ZERO_HANDLE) {
      state.claim = null;
      $("treaty-message").textContent =
        "Claim " + claimId + " has not been calculated on treaty " + state.treaty.id + " yet (zero handles). The adjuster creates it with “Calculate claim”.";
      await loadHandles();
      return;
    }
    const me = state.treaty.reinsurers.find((r) => sameAddr(r, state.account));
    if (me) {
      const payHex = await ethCall(CONFIG.layerline, encodeCall(SEL.claimPaymentOf, ["uint", "address", "uint"], [state.treaty.id, me, claimId]));
      c.myPayment = wBytes32(words(payHex)[0]);
    }
    state.claim = c;
    $("treaty-message").textContent = "Claim " + claimId + " loaded (" + (c.settled ? "settled" : "in progress") + ").";
    await loadHandles();
    renderActions();
  } catch (err) {
    $("treaty-message").textContent = "Could not load claim: " + friendlyError(err);
  }
}

/* ---------------- Zama SDK (lazy CDN) ---------------- */
let zamaModules = null;
async function loadZama(statusEl) {
  if (zamaModules) return zamaModules;
  if (statusEl) statusEl.textContent = "Preparing secure encryption…";
  try {
    let mods;
    try {
      mods = await Promise.all([
        import("viem"),
        import("viem/chains"),
        import("@fhevm/sdk/viem"),
        import("@fhevm/sdk/chains"),
      ]);
    } catch (primaryErr) {
      /* Import-map CDN failed (offline, blocked, or version not mirrored):
         try the same pinned versions from a second CDN before giving up. */
      if (statusEl) statusEl.textContent = "Still preparing secure encryption…";
      mods = await Promise.all([
        import("https://esm.sh/viem@2.58.15"),
        import("https://esm.sh/viem@2.58.15/chains"),
        import("https://esm.sh/@fhevm/sdk@0.14.10/viem"),
        import("https://esm.sh/@fhevm/sdk@0.14.10/chains"),
      ]).catch(() => { throw primaryErr; });
    }
    const [viem, viemChains, sdkViem, sdkChains] = mods;
    zamaModules = { viem, viemChains, sdkViem, sdkChains };
    return zamaModules;
  } catch (err) {
    throw new Error(
      "Secure encryption could not load. Check your connection, refresh the page, and try again. Nothing was sent."
    );
  }
}

/* Fresh client per relayer attempt: reusing one after a timeout can leave
   its request state terminated (learned from the seed script). */
async function freshFhevmClient() {
  const { viem, viemChains, sdkViem, sdkChains } = await loadZama();
  if (sdkViem.hasFhevmRuntimeConfig && !sdkViem.hasFhevmRuntimeConfig())
    sdkViem.setFhevmRuntimeConfig({ singleThread: true });
  const publicClient = viem.createPublicClient({
    chain: viemChains.bscTestnet,
    transport: viem.http(CONFIG.rpcUrls[0]),
  });
  /* BSC testnet has no KMSGeneration contract, so the SDK verifies the FHE
     public key/CRS against Sepolia (same Zama testnet gateway/relayer).
     Read-only; all Layerline transactions stay on chain 97. */
  const sepoliaClient = viem.createPublicClient({
    chain: viemChains.sepolia,
    transport: viem.http(CONFIG.sepoliaRpc),
  });
  return sdkViem.createFhevmClient({
    publicClient,
    chain: sdkChains.bscTestnet,
    options: { keyVerification: { chain: sdkChains.sepolia, client: sepoliaClient } },
  });
}

const relayerOptions = (onProgress) => ({
  timeout: CONFIG.relayerTimeoutMs,
  fetchRetries: 2,
  fetchRetryDelayInMilliseconds: 10_000,
  onProgress: (p) => {
    if (onProgress)
      onProgress("Secure encryption is still working. This can take a little while on testnet.");
  },
});

async function encryptValue(type, value, statusEl) {
  requireWallet("encryption");
  const client = await freshFhevmClient();
  if (statusEl) statusEl.textContent = "Encrypting securely with Zama. This can take seconds to minutes — please keep this page open.";
  const result = await client.encryptValue({
    value: { type, value },
    contractAddress: CONFIG.layerline,
    userAddress: state.account,
    options: relayerOptions((m) => statusEl && (statusEl.textContent = m)),
  });
  return { handle: result.encryptedValue, proof: result.inputProof };
}

async function getPermit(statusEl) {
  requireWallet("decrypt");
  if (state.permit && sameAddr(state.permit.account, state.account)) return state.permit;
  const { viem, viemChains } = await loadZama();
  const client = await freshFhevmClient();
  if (statusEl) statusEl.textContent = "Generating a transport key pair and asking your wallet to sign a decrypt permit (no transaction, no funds)…";
  const transportKeyPair = await client.generateTransportKeyPair();
  const walletClient = viem.createWalletClient({
    account: state.account,
    chain: viemChains.bscTestnet,
    transport: viem.custom(provider()),
  });
  const signedPermit = await client.signLegacyDecryptionPermit({
    contractAddresses: [CONFIG.layerline],
    startTimestamp: Math.floor(Date.now() / 1000),
    durationSeconds: 86_400,
    signerAddress: state.account,
    signer: walletClient,
    transportKeyPair,
  });
  state.permit = { account: state.account, transportKeyPair, signedPermit };
  return state.permit;
}

function formatClear(kind, typed) {
  const v = typed && typeof typed === "object" && "value" in typed ? typed.value : typed;
  if (typeof v === "boolean") return v ? "true ✓" : "false";
  const n = BigInt(v);
  if (kind === "uint64") {
    const dollars = Number(n) / 10 ** CONFIG.tokenDecimals;
    return n.toString() + " base units = $" + dollars.toLocaleString("en-US", { maximumFractionDigits: 6 }) + " cUSDC";
  }
  if (kind === "uint16") return n.toString() + " bps = " + (Number(n) / 100).toString() + "%";
  return n.toString();
}

async function decryptUser(handle, label, kind, resultEl) {
  try {
    requireWallet("decrypt");
    resultEl.textContent = "Preparing decrypt permit…";
    const permit = await getPermit(resultEl);
    const client = await freshFhevmClient();
    resultEl.textContent = "Asking the Zama relayer to decrypt “" + label + "” for your wallet…";
    const clear = await client.decryptValue({
      encryptedValue: handle,
      contractAddress: CONFIG.layerline,
      transportKeyPair: permit.transportKeyPair,
      signedPermit: permit.signedPermit,
      options: relayerOptions((m) => (resultEl.textContent = m)),
    });
    resultEl.innerHTML = "<strong>🔓 " + esc(formatClear(kind, clear)) + "</strong>";
    log("Decrypted “" + esc(label) + "” for " + esc(short(state.account)) + ".");
  } catch (err) {
    resultEl.textContent = "Decrypt did not complete: " + friendlyError(err);
    log("Decrypt “" + esc(label) + "” failed: " + esc(friendlyError(err)), "error");
  }
}

async function decryptPublic(handle, label, resultEl) {
  try {
    resultEl.textContent = "Asking the Zama relayer for the public value of “" + label + "” (no wallet needed)…";
    const client = await freshFhevmClient();
    const clear = await client.decryptPublicValue({
      encryptedValue: handle,
      options: relayerOptions((m) => (resultEl.textContent = m)),
    });
    resultEl.innerHTML = "<strong>🔓 " + esc(formatClear("bool", clear)) + "</strong> (public bit)";
    log("Public-decrypted “" + esc(label) + "”.");
  } catch (err) {
    resultEl.textContent = "Public decrypt did not complete: " + friendlyError(err);
    log("Public decrypt “" + esc(label) + "” failed: " + esc(friendlyError(err)), "error");
  }
}

function wireDecryptButtons(root) {
  root.querySelectorAll("[data-decrypt-user]").forEach((btn) =>
    btn.addEventListener("click", () =>
      decryptUser(btn.dataset.decryptUser, btn.dataset.label, btn.dataset.kind,
        btn.closest(".handle-row").querySelector(".handle-result"))));
  root.querySelectorAll("[data-decrypt-public]").forEach((btn) =>
    btn.addEventListener("click", () =>
      decryptPublic(btn.dataset.decryptPublic, btn.dataset.label,
        btn.closest(".handle-row").querySelector(".handle-result"))));
  root.querySelectorAll("[data-decrypt-none]").forEach((btn) =>
    btn.addEventListener("click", () => {
      btn.closest(".handle-row").querySelector(".handle-result").textContent =
        "“" + btn.dataset.decryptNone + "” is a zero handle — the contract has not set this value yet, so there is nothing to decrypt.";
    }));
}

/* ---------------- transactions ---------------- */
async function sendTx(to, data, label, statusEl) {
  requireWallet(label);
  if (statusEl) statusEl.textContent = "Opening your wallet: " + label + " on BSC testnet. Check the contract address before approving.";
  const hash = await provider().request({
    method: "eth_sendTransaction",
    params: [{ from: state.account, to, data, value: "0x0" }],
  });
  const link = `<a href="${CONFIG.explorer}/tx/${hash}" target="_blank" rel="noopener noreferrer">${short(hash)} ↗</a>`;
  if (statusEl) statusEl.innerHTML = "Transaction sent: " + link + " — waiting for confirmation…";
  log(label + " sent: " + link);
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    try {
      const receipt = await rpc("eth_getTransactionReceipt", [hash]);
      if (receipt) {
        const ok = receipt.status === "0x1";
        if (statusEl)
          statusEl.innerHTML = ok
            ? "Confirmed ✓ " + link + " (block " + BigInt(receipt.blockNumber).toString() + "). Refreshing live state…"
            : "Transaction reverted on-chain ✗ " + link + " — the contract rejected it; no state changed.";
        log(label + (ok ? " confirmed." : " reverted."), ok ? "ok" : "error");
        await refreshLive();
        if (state.treaty) await loadTreaty(state.treaty.id, { quiet: true });
        await refreshBalance();
        return { hash, ok, receipt };
      }
    } catch { /* keep polling */ }
  }
  if (statusEl) statusEl.innerHTML = "Still pending after 3 minutes: " + link + " — check BscScan; this page will not claim success without a receipt.";
  return { hash, ok: null };
}

const dollarsToBase = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error("Enter a valid non-negative dollar amount.");
  return BigInt(Math.round(n * 10 ** CONFIG.tokenDecimals));
};

/* ---------------- role actions ---------------- */
function actionBlock(title, desc, inner) {
  return `<div class="action-block"><h4>${esc(title)}</h4><p class="card-sub">${desc}</p>${inner}
    <p class="sim-status action-status" role="status" aria-live="polite"></p></div>`;
}

function renderActions() {
  const box = $("actions-result");
  if (!box) return;
  if (!state.account) {
    box.innerHTML = '<p class="empty-state">Connect a wallet, then load a treaty. Your role decides which actions appear. Creating a treaty (below) only needs a connected wallet.</p>';
    return;
  }
  if (state.chainId !== CONFIG.chainId) {
    box.innerHTML = '<p class="empty-state">Wrong network (chain ' + esc(state.chainId) + '). Switch to BSC testnet (97) — actions stay blocked until then.</p>';
    return;
  }
  if (!state.treaty) {
    box.innerHTML = '<p class="empty-state">No treaty loaded. Load one above — or create the first treaty below' +
      (state.treatyCount === 0n ? " (zero exist on-chain right now)." : ".") + "</p>";
    return;
  }
  const t = state.treaty;
  const role = roleOf(state.account);
  const claimId = $("claim-id").value || "1";
  const reinsurerOptions = t.reinsurers
    .map((r, i) => `<option value="${esc(r)}">Reinsurer ${i + 1} · ${esc(short(r))}</option>`).join("");
  let html = `<p class="card-sub">Treaty #${esc(t.id)} · ${esc(STATUS[t.status])} · you are <strong>${esc(role)}</strong>.</p>`;

  if (role === "Cedent") {
    html += actionBlock("Submit placement",
      "Contract checks encrypted shares sum to 100% and collateral covers the limit, then publishes only the placement bit. Needs every reinsurer's share + collateral first.",
      `<button class="btn btn-primary" type="button" data-action="submit-placement">Submit placement</button>`);
    html += actionBlock("Finalise placement",
      "Public-decrypts the placement bit via the relayer and records it on-chain with the KMS proof. Anyone may relay this; the proof cannot be forged.",
      `<button class="btn btn-primary" type="button" data-action="finalise-placement">Decrypt bit &amp; finalise</button>`);
    html += actionBlock("Close treaty",
      "Only from Placed status. This is final for this treaty.",
      `<button class="btn btn-ghost" type="button" data-action="close-treaty">Close treaty</button>`);
  }
  if (role && role.startsWith("Reinsurer")) {
    html += actionBlock("Submit my encrypted share",
      "Your market share in basis points (5000 = 50%). Encrypted via the relayer; rivals never see it.",
      `<div class="inline-form"><label>Share (bps) <input type="number" min="1" max="10000" step="1" value="3000" data-input="share-bps"></label>
       <button class="btn btn-primary" type="button" data-action="submit-share">Encrypt &amp; submit share</button></div>`);
    html += actionBlock("Submit encrypted collateral (cUSDC)",
      "Step 1 sets Layerline as ERC-7984 operator on cUSDCMock for 1 hour — time-limited but <strong>unlimited in amount</strong>, so use a disposable testnet wallet. Step 2 encrypts the amount and deposits it. You need wrapped cUSDC first.",
      `<div class="inline-form"><label>Collateral ($) <input type="number" min="0" step="any" value="450" data-input="collateral-usd"></label></div>
       <div class="btn-row"><button class="btn btn-ghost" type="button" data-action="set-operator">1 · Allow operator (1h)</button>
       <button class="btn btn-primary" type="button" data-action="submit-collateral">2 · Encrypt &amp; submit collateral</button></div>`);
  }
  if (role === "Adjuster") {
    html += actionBlock("Calculate claim (phase 1)",
      "Encrypts the ground-up loss and lets the contract compute the recovery. Claim ID comes from the box above (currently " + esc(claimId) + ").",
      `<div class="form-grid"><label>Document label <input type="text" value="layerline-demo-claim-${esc(claimId)}" data-input="claim-label"></label>
       <label>Ground-up loss ($) <input type="number" min="0" step="any" value="850" data-input="claim-usd"></label></div>
       <button class="btn btn-primary" type="button" data-action="calculate-claim">Encrypt loss &amp; calculate</button>`);
    html += actionBlock("Finalise claim (phase 3)",
      "After every reinsurer share is settled: erodes the aggregate limit, computes reinstatement premium, transfers recovery to the cedent in cUSDC.",
      `<button class="btn btn-primary" type="button" data-action="finalise-claim">Finalise claim ${esc(claimId)}</button>`);
  }
  if (role === "Auditor") {
    html += `<p class="empty-state">Auditor role: decrypt the solvency bit in section 3. In this contract version that bit — not the amounts — is your decrypt right.</p>`;
  }
  /* Permissionless phases: anyone may relay them. */
  html += actionBlock("Settle one reinsurer's share (phase 2, anyone may relay)",
    "Pays that reinsurer's encrypted share of claim " + esc(claimId) + " from its collateral. Repeat per reinsurer.",
    `<div class="inline-form"><label>Reinsurer <select data-input="settle-reinsurer">${reinsurerOptions}</select></label>
     <button class="btn btn-ghost" type="button" data-action="settle-share">Settle share</button></div>`);
  html += actionBlock("Record premium share (phase 4, anyone may relay)",
    "Records that reinsurer's share of the reinstatement premium for claim " + esc(claimId) + " after finalisation.",
    `<div class="inline-form"><label>Reinsurer <select data-input="premium-reinsurer">${reinsurerOptions}</select></label>
     <button class="btn btn-ghost" type="button" data-action="record-premium">Record premium share</button></div>`);

  box.innerHTML = html;
  box.querySelectorAll("[data-action]").forEach((btn) =>
    btn.addEventListener("click", () => runAction(btn)));
}

async function runAction(btn) {
  const block = btn.closest(".action-block");
  const statusEl = block.querySelector(".action-status");
  const input = (name) => block.querySelector(`[data-input="${name}"]`)?.value;
  const t = state.treaty;
  const claimId = $("claim-id").value || "1";
  btn.disabled = true;
  try {
    requireWallet("this action");
    switch (btn.dataset.action) {
      case "submit-placement":
        await sendTx(CONFIG.layerline, encodeCall(SEL.submitPlacement, ["uint"], [t.id]), "Submit placement", statusEl);
        break;
      case "finalise-placement": {
        statusEl.textContent = "Reading the placement handle, then public-decrypting it via the relayer…";
        const hex = await ethCall(CONFIG.layerline, encodeCall(SEL.placementBit, ["uint"], [t.id]));
        const handle = wBytes32(words(hex)[0]);
        if (handle === ZERO_HANDLE) throw new Error("Placement bit is not set yet — submit placement first.");
        const client = await freshFhevmClient();
        const dec = await client.decryptPublicValuesWithSignatures({
          encryptedValues: [handle],
          options: relayerOptions((m) => (statusEl.textContent = m)),
        });
        const placed = dec.clearValues[0].value;
        if (typeof placed !== "boolean") throw new Error("Relayer did not return a boolean placement bit.");
        statusEl.textContent = "Placement bit is " + placed + ". Recording it on-chain with the KMS proof…";
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.finalisePlacement, ["uint", "bool", "bytes", "bytes"],
            [t.id, placed, dec.checkSignaturesArgs.abiEncodedCleartexts, dec.checkSignaturesArgs.decryptionProof]),
          "Finalise placement", statusEl);
        break;
      }
      case "close-treaty":
        if (!window.confirm("Close treaty " + t.id + "? This is final.")) {
          statusEl.textContent = "Cancelled — nothing sent.";
          break;
        }
        await sendTx(CONFIG.layerline, encodeCall(SEL.closeTreaty, ["uint"], [t.id]), "Close treaty", statusEl);
        break;
      case "submit-share": {
        const bps = Number(input("share-bps"));
        if (!Number.isInteger(bps) || bps < 1 || bps > 10000) throw new Error("Share must be 1–10000 bps.");
        const enc = await encryptValue("uint16", bps, statusEl);
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.submitShare, ["uint", "bytes32", "bytes"], [t.id, enc.handle, enc.proof]),
          "Submit encrypted share", statusEl);
        break;
      }
      case "set-operator": {
        const until = Math.floor(Date.now() / 1000) + 3600;
        await sendTx(CONFIG.token,
          encodeCall(SEL.setOperator, ["address", "uint"], [CONFIG.layerline, until]),
          "Set Layerline as cUSDC operator (1h)", statusEl);
        break;
      }
      case "submit-collateral": {
        const isOpHex = await ethCall(CONFIG.token,
          encodeCall(SEL.isOperator, ["address", "address"], [state.account, CONFIG.layerline]));
        if (!wBool(words(isOpHex)[0]))
          throw new Error("Layerline is not your cUSDC operator yet — do step 1 first, then retry. Nothing was sent.");
        const amount = dollarsToBase(input("collateral-usd"));
        const enc = await encryptValue("uint64", amount, statusEl);
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.submitCollateral, ["uint", "bytes32", "bytes"], [t.id, enc.handle, enc.proof]),
          "Submit encrypted collateral", statusEl);
        break;
      }
      case "calculate-claim": {
        const { viem } = await loadZama(statusEl);
        const label = (input("claim-label") || "").trim();
        if (!label) throw new Error("Give the claim a document label (its hash goes on-chain, not the document).");
        const docHash = viem.keccak256(viem.stringToBytes(label));
        const amount = dollarsToBase(input("claim-usd"));
        const enc = await encryptValue("uint64", amount, statusEl);
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.calculateClaim, ["uint", "uint", "bytes32", "bytes32", "bytes"],
            [t.id, claimId, docHash, enc.handle, enc.proof]),
          "Calculate claim " + claimId, statusEl);
        break;
      }
      case "settle-share":
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.settleClaimShare, ["uint", "uint", "address"], [t.id, claimId, input("settle-reinsurer")]),
          "Settle reinsurer share (claim " + claimId + ")", statusEl);
        break;
      case "finalise-claim":
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.finaliseClaim, ["uint", "uint"], [t.id, claimId]),
          "Finalise claim " + claimId, statusEl);
        break;
      case "record-premium":
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.recordPremiumShare, ["uint", "uint", "address"], [t.id, claimId, input("premium-reinsurer")]),
          "Record premium share (claim " + claimId + ")", statusEl);
        break;
      default:
        statusEl.textContent = "Unknown action — nothing sent.";
    }
  } catch (err) {
    statusEl.textContent = friendlyError(err);
    log("Action failed: " + esc(friendlyError(err)), "error");
  } finally {
    btn.disabled = false;
  }
}

/* ---------------- encrypt test + create treaty ---------------- */
async function encryptTest() {
  const statusEl = $("enc-status");
  const btn = $("encrypt-btn");
  btn.disabled = true;
  statusEl.textContent = "Encrypting your claim amount securely…";
  try {
    requireWallet("encrypting the claim amount");
    const dollars = Number($("enc-value").value);
    if (!Number.isFinite(dollars) || dollars < 0)
      throw new Error("Enter a claim amount of $0 or more.");
    const started = Date.now();
    await encryptValue("uint64", dollarsToBase(dollars), statusEl);
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    const shown = dollars.toLocaleString("en-US", { maximumFractionDigits: 6 });
    statusEl.textContent = "Encrypted ✓ Your $" + shown + " claim amount is now hidden. No transaction was sent and no funds moved.";
    $("enc-result").innerHTML =
      `<dl class="field-list compact">
         <div><dt>Claim amount</dt><dd>$${esc(shown)}</dd></div>
         <div><dt>Result</dt><dd>Encrypted and ready to use privately</dd></div>
       </dl>`;
    log("Claim amount encrypted successfully (" + secs + "s).");
  } catch (err) {
    statusEl.textContent = friendlyError(err);
    log("Claim amount encryption failed: " + esc(friendlyError(err)), "error");
  } finally {
    btn.disabled = false;
  }
}

async function createTreaty() {
  const statusEl = $("create-status");
  const btn = $("create-treaty-btn");
  btn.disabled = true;
  try {
    requireWallet("creating a treaty");
    const adjuster = $("ct-adjuster").value.trim();
    const auditor = $("ct-auditor").value.trim();
    const reinsurers = $("ct-reinsurers").value.split(/[\s,]+/).filter(Boolean);
    if (!isAddr(adjuster)) throw new Error("Adjuster must be a valid 0x address.");
    if (!isAddr(auditor)) throw new Error("Auditor must be a valid 0x address.");
    if (reinsurers.length < 2 || reinsurers.length > 10)
      throw new Error("Add 2–10 reinsurer addresses (comma or space separated).");
    if (!reinsurers.every(isAddr)) throw new Error("Every reinsurer must be a valid 0x address.");
    if (reinsurers.some((r) => sameAddr(r, state.account)))
      throw new Error("You (the cedent) cannot also be a reinsurer on your own treaty — the contract rejects that.");
    if (new Set(reinsurers.map((r) => r.toLowerCase())).size !== reinsurers.length)
      throw new Error("Reinsurer addresses must be unique.");
    const premiumBps = Number($("ct-premium").value);
    if (!Number.isInteger(premiumBps) || premiumBps < 0 || premiumBps > 10000)
      throw new Error("Reinstatement premium must be 0–10000 bps.");

    const steps = [
      ["retention", "uint64", dollarsToBase($("ct-retention").value)],
      ["layer limit", "uint64", dollarsToBase($("ct-limit").value)],
      ["aggregate limit", "uint64", dollarsToBase($("ct-aggregate").value)],
      ["reinstatement premium", "uint16", premiumBps],
    ];
    const encrypted = [];
    for (let i = 0; i < steps.length; i++) {
      statusEl.textContent = `Encrypting ${steps[i][0]} (${i + 1}/4) via the Zama relayer… if this times out, no transaction is sent.`;
      encrypted.push(await encryptValue(steps[i][1], steps[i][2], statusEl));
    }
    statusEl.textContent = "All four terms encrypted. Opening your wallet to create the treaty…";
    const data = encodeCall(
      SEL.createTreaty,
      ["address", "address", "address[]", "bytes32", "bytes", "bytes32", "bytes", "bytes32", "bytes", "bytes32", "bytes"],
      [adjuster, auditor, reinsurers,
       encrypted[0].handle, encrypted[0].proof,
       encrypted[1].handle, encrypted[1].proof,
       encrypted[2].handle, encrypted[2].proof,
       encrypted[3].handle, encrypted[3].proof]
    );
    const { ok } = await sendTx(CONFIG.layerline, data, "Create treaty", statusEl);
    if (ok && state.treatyCount !== null) {
      $("treaty-id").value = (state.treatyCount).toString();
      await loadTreaty(state.treatyCount);
    }
  } catch (err) {
    statusEl.textContent = friendlyError(err);
    log("Create treaty failed: " + esc(friendlyError(err)), "error");
  } finally {
    btn.disabled = false;
  }
}

/* ---------------- wiring ---------------- */
function copyText(text, statusEl, label) {
  const done = () => statusEl && (statusEl.textContent = "Copied " + label + ": " + text);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => {
      if (statusEl) statusEl.textContent = label + ": " + text + " (copy not available here)";
    });
  } else if (statusEl) statusEl.textContent = label + ": " + text;
}

function init() {
  $("wallet-btn").addEventListener("click", () => {
    if (state.account && state.chainId !== CONFIG.chainId) {
      switchToTestnet()
        .then(async () => {
          state.chainId = parseInt(await provider().request({ method: "eth_chainId" }), 16);
          renderWallet("Switched to BSC testnet (97).");
          refreshBalance();
        })
        .catch((e) => renderWallet(friendlyError(e)));
    } else if (state.account) {
      document.getElementById("live").scrollIntoView({ behavior: "smooth" });
      renderWallet("Already connected as " + state.account + " on chain " + state.chainId + ".");
    } else connectWallet();
  });
  $("wallet-connect-2").addEventListener("click", connectWallet);
  $("wallet-switch").addEventListener("click", async () => {
    try {
      if (!provider()) throw new Error("No injected wallet found. Install MetaMask or open this page in a wallet browser first.");
      renderWallet("Asking your wallet to switch to BSC testnet (97)…");
      await switchToTestnet();
      state.chainId = parseInt(await provider().request({ method: "eth_chainId" }), 16);
      renderWallet(state.chainId === CONFIG.chainId
        ? "On BSC testnet (97) ✓" + (state.account ? "" : " Now connect your wallet.")
        : "Wallet is still on chain " + state.chainId + ". Switch manually to BSC testnet (97).");
      refreshBalance();
    } catch (err) {
      renderWallet(friendlyError(err));
    }
  });
  $("wallet-disconnect").addEventListener("click", () => {
    if (!state.account) {
      renderWallet("Nothing to disconnect — no wallet is connected to this page.");
      return;
    }
    disconnectWallet();
  });
  $("refresh-live").addEventListener("click", async () => {
    $("live-badge").innerHTML = '<span class="dot" aria-hidden="true"></span> Checking…';
    await refreshLive();
  });
  $("copy-contract").addEventListener("click", () =>
    copyText(CONFIG.layerline, $("copy-contract-status"), "contract address"));
  $("copy-contract-2").addEventListener("click", () =>
    copyText(CONFIG.layerline, $("copy-status"), "contract address"));
  $("load-treaty").addEventListener("click", () => {
    const id = $("treaty-id").value;
    if (!id || BigInt(id) < 1n) {
      $("treaty-message").textContent = "Enter a treaty ID of 1 or more.";
      return;
    }
    loadTreaty(id);
  });
  $("load-claim").addEventListener("click", loadClaim);
  $("claim-id").addEventListener("change", renderActions);
  $("encrypt-btn").addEventListener("click", encryptTest);
  $("create-treaty-btn").addEventListener("click", createTreaty);

  const p = provider();
  if (p && p.on) {
    p.on("accountsChanged", (accounts) => {
      state.account = accounts && accounts[0] ? accounts[0] : null;
      state.permit = null;
      renderWallet(state.account
        ? "Account changed to " + state.account + "."
        : "Wallet locked or disconnected in the wallet itself.");
      refreshBalance();
      if (state.treaty) loadTreaty(state.treaty.id, { quiet: true });
    });
    p.on("chainChanged", (hex) => {
      state.chainId = parseInt(hex, 16);
      renderWallet(state.chainId === CONFIG.chainId
        ? "On BSC testnet (97) ✓"
        : "Network changed to chain " + state.chainId + " — Layerline needs BSC testnet (97). Writes are blocked.");
      refreshBalance();
    });
  } else {
    renderWallet("No injected wallet detected. You can still read the live contract and take the tour; connect from a wallet browser to act.");
  }

  renderWallet();
  refreshLive();
  log("Page ready. Reading live contract state from BSC testnet RPC…");
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();

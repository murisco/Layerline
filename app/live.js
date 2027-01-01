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

const STATUS = ["Draft — not active yet", "Waiting to start (placement submitted)", "Active (placed)", "Closed"];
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

const CUSTOM_ERROR_SELECTORS = {
  "0xe6c4247b": "InvalidAddress", "0xbd8da931": "InvalidReinsurerSet",
  "0x996221da": "TreatyNotFound", "0x8e78f0cb": "WrongStatus",
  "0x06c0b113": "NotCedent", "0xd992db81": "NotAdjuster",
  "0xfae1dc18": "NotInvitedReinsurer", "0x9fbfc589": "AlreadySubmitted",
  "0xcfee82d0": "IncompletePlacement", "0x44b39ad8": "ClaimAlreadySettled",
};
function decodeRevert(err) {
  const data = (err && (err.data || (err.rpcError && err.rpcError.data))) || "";
  const raw = (err && err.message) || "";
  const names = {
    InvalidAddress: "One of the wallet addresses is not valid.",
    InvalidReinsurerSet: "Helper-company list is not valid: use 2–10 different wallets, and you cannot list yourself.",
    TreatyNotFound: "That agreement does not exist yet.",
    WrongStatus: "This step is not available for the agreement/claim in its current state. It may already be done, or an earlier step is missing.",
    NotCedent: "Only the insurance company that created this agreement can do this step.",
    NotAdjuster: "Only the claim checker can do this step.",
    NotInvitedReinsurer: "This wallet is not a helper company on this agreement.",
    AlreadySubmitted: "This was already submitted. Doing it again is blocked so nothing is double-counted.",
    IncompletePlacement: "Not ready yet: every helper company must send its share and lock money first, and shares must total 100%.",
    ClaimAlreadySettled: "This claim was already worked out or paid. It cannot be done twice.",
  };
  const sel = typeof data === "string" ? data.slice(0, 10).toLowerCase() : "";
  if (CUSTOM_ERROR_SELECTORS[sel]) return names[CUSTOM_ERROR_SELECTORS[sel]];
  for (const [name, plain] of Object.entries(names)) if (raw.includes(name)) return plain;
  if (/execution reverted|revert/i.test(raw))
    return "The program rejected this step before your wallet opened. The agreement state or an earlier step does not allow it yet. Nothing was sent.";
  return null;
}
function friendlyError(err) {
  const raw = (err && (err.shortMessage || err.message)) || String(err || "Unknown error");
  if (/user rejected|denied|4001/i.test(raw)) return "You rejected the request in your wallet. Nothing was sent.";
  if (/insufficient funds|insufficient balance|not enough.*(bnb|gas|funds)/i.test(raw))
    return "Not enough test BNB in this wallet to pay the network fee. This is BSC testnet (97) — get free test BNB from a faucet, then try again. Nothing was sent.";
  if (/gas required exceeds|out of gas|gas limit|intrinsic gas/i.test(raw))
    return "The wallet could not estimate the network fee for this step, usually because the program would reject it in its current state. Nothing was sent.";
  if (/nonce|already known|replacement transaction/i.test(raw))
    return "Wallet transaction order problem (nonce). Wait a few seconds for pending transactions, then try again. Nothing new was sent.";
  const reverted = decodeRevert(err);
  if (reverted) return reverted;
  if (/WebAssembly|wasm-unsafe-eval|Content Security Policy|unsafe-eval/i.test(raw))
    return "Secure encryption could not start in this browser. Nothing was sent. Please refresh the page and try again.";
  if (/timeout|timed out|HeadersTimeout/i.test(raw))
    return "Secure hiding/opening took too long and did not answer. Nothing was sent. Please try again later. (Zama relayer timeout)";
  if (/Failed to fetch|NetworkError|fetch failed|Load failed/i.test(raw))
    return "Network request failed. Check your connection and try again — nothing was sent.";
  if (/TreatyNotFound/i.test(raw)) return "That agreement does not exist yet. (Treaty not found)";
  /* Messages written for people in this file pass through. */
  if (/^(Connect your wallet|Wrong network|Enter |Add |Claim checker|Money checker|Helper compan|You are the insurance company|Extra premium|Your share|Secure |No wallet|No injected wallet|Wallet returned|Open an agreement|That agreement|That claim|This agreement|Give the claim|Layerline does not|Layerline is not|Opening|Hiding|All four|Cancelled|Unknown action|Only the|This step|This was already|This claim|This number|Not ready|Not enough|The program rejected|Hiding |Secure hiding|Agreement number|Claim number|Total cover|You pay first|Amounts|Each helper)/.test(raw))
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
      badge.innerHTML = '<span class="dot dot-amber" aria-hidden="true"></span> Live · no agreement yet';
      $("live-summary").textContent =
        "The program is live and answering, but no agreements exist yet. You can create the first protection agreement in Try it.";
      $("top-bar-text").textContent =
        "Program live on the test network, no agreements yet. Test only, no real money.";
      $("treaty-lookup-sub").textContent =
        "No agreements exist right now, so Agreement 1 will honestly show “not found”. Create the first agreement in Try it.";
    } else {
      badge.innerHTML = '<span class="dot" aria-hidden="true"></span> Live';
      $("live-summary").textContent =
        count.toString() + " agreement(s) recorded. Open one in the Agreement tab to see who is involved, its status and hidden numbers.";
      $("top-bar-text").textContent =
        "Live on the test network with " + count.toString() + " agreement(s). Test only, no real money.";
      $("treaty-lookup-sub").textContent =
        count.toString() + " agreement(s) exist. Open one by number — people and status are public, amounts stay hidden.";
    }
    log(`Live check OK: ${count} agreement(s), next number ${next}, latest record ${BigInt(blockHex)}.`);
    return true;
  } catch (err) {
    badge.innerHTML = '<span class="dot dot-red" aria-hidden="true"></span> Live check unavailable';
    $("live-summary").textContent =
      "Could not check the live agreement record just now: " + friendlyError(err) +
      " Press Refresh to retry. The rest of the page still works.";
    $("proof-count").textContent = "Could not read — retry";
    log("Live check failed: " + esc(friendlyError(err)), "error");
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
  $("wallet-connect-2").textContent = connected ? (wrongNet ? "Switch to test network" : "Wallet connected ✓") : "Connect wallet";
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
  if (sameAddr(account, t.cedent)) return "Insurance company (cedent)";
  if (sameAddr(account, t.adjuster)) return "Claim checker (adjuster)";
  if (sameAddr(account, t.auditor)) return "Money checker (auditor)";
  const i = t.reinsurers.findIndex((r) => sameAddr(account, r));
  if (i >= 0) return "Helper company " + (i + 1) + " of " + t.reinsurers.length + " (reinsurer)";
  return "Not part of this agreement";
}
function renderRole() {
  $("wallet-role").textContent = !state.account
    ? "Connect, then open an agreement"
    : !state.treaty
      ? "Open an agreement to see your part"
      : roleOf(state.account) + " (Agreement " + state.treaty.id + ")";
}

async function refreshBalance() {
  if (!state.account) return ($("wallet-balance").textContent = "—");
  try {
    const hex = await rpc("eth_getBalance", [state.account, "latest"]);
    const wei = BigInt(hex);
    $("wallet-balance").textContent =
      (Number(wei) / 1e18).toFixed(4).replace(/0+$/, "").replace(/\.$/, "") + " tBNB" +
      (wei === 0n ? " — you need test coins for fees (test BNB / gas)" : "");
  } catch {
    $("wallet-balance").textContent = "Could not read";
  }
}

async function switchToTestnet() {
  const p = provider();
  if (!p) throw new Error("No wallet found in this browser. Install a wallet such as MetaMask, or open this page inside a wallet app, then connect.");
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
    renderWallet("No wallet found in this browser. Install a wallet such as MetaMask, or open this page inside a wallet app. Reading agreements needs no wallet.");
    log("Connect pressed, but no wallet was found in this browser.", "error");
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
        ? "Connected on the test network. Open an agreement to see your part and next actions."
        : "Connected, but still on chain " + state.chainId + ". Use “Switch to BSC testnet” — writes are blocked on the wrong network."
    );
    log("Wallet connected: " + esc(short(state.account)) + " on test network " + state.chainId + ".");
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
  if (!opts.quiet) $("treaty-message").textContent = "Opening Agreement " + id + "…";
  try {
    const partiesHex = await ethCall(CONFIG.layerline, encodeCall(SEL.treatyParties, ["uint"], [id]));
    const pw = words(partiesHex);
    if (pw.length < 4) throw new Error("That agreement does not exist yet.");
    const [cedent, adjuster, auditor] = [wAddr(pw[0]), wAddr(pw[1]), wAddr(pw[2])];
    const status = Number(wUint(pw[3]));
    if (/^0x0{40}$/.test(cedent)) throw new Error("That agreement does not exist yet.");
    const reinsHex = await ethCall(CONFIG.layerline, encodeCall(SEL.reinsurersOf, ["uint"], [id]));
    const rw = words(reinsHex);
    const len = Number(wUint(rw[1] || "0"));
    const reinsurers = rw.slice(2, 2 + len).map(wAddr);
    state.treaty = { id: id.toString(), cedent, adjuster, auditor, status, reinsurers };
    $("treaty-message").textContent =
      "Agreement " + id + " opened: " + STATUS[status] + ", " + reinsurers.length + " helper companies. Amounts below stay hidden.";
    renderTreaty();
    renderRole();
    renderActions();
    await loadHandles();
    log("Agreement " + id + " opened (" + STATUS[status] + ").");
  } catch (err) {
    state.treaty = null;
    const msg = /revert/i.test(err.message || "")
      ? "That agreement does not exist yet. " +
        (state.treatyCount === 0n
          ? "No agreements exist right now."
          : "Check the agreement number above.")
      : friendlyError(err);
    $("treaty-message").textContent = msg;
    $("treaty-result").innerHTML = "";
    $("handles-result").innerHTML =
      '<p class="empty-state">No agreement opened. ' + esc(msg) + "</p>";
    renderRole();
    renderActions();
    log("Open Agreement " + id + " failed: " + esc(msg), "error");
  }
}

function partyRow(label, tech, addr) {
  const you = sameAddr(addr, state.account) ? ' <span class="badge badge-live">you</span>' : "";
  return `<div><dt><span class="plain-label">${esc(label)}</span><span class="tech-label">${esc(tech)}</span></dt><dd class="mono break"><a href="${CONFIG.explorer}/address/${esc(addr)}" target="_blank" rel="noopener noreferrer">${esc(addr)}</a>${you}</dd></div>`;
}
function renderTreaty() {
  const t = state.treaty;
  if (!t) return ($("treaty-result").innerHTML = "");
  $("treaty-result").innerHTML = `
    <dl class="field-list compact">
      <div><dt><span class="plain-label">Agreement</span><span class="tech-label">Treaty</span></dt><dd>#${esc(t.id)} · ${esc(STATUS[t.status] || t.status)}</dd></div>
      ${partyRow("Insurance company wallet", "Cedent", t.cedent)}
      ${partyRow("Claim checker wallet", "Adjuster", t.adjuster)}
      ${partyRow("Money checker wallet", "Auditor", t.auditor)}
      ${t.reinsurers.map((r, i) => partyRow("Helper company " + (i + 1) + " wallet", "Reinsurer " + (i + 1), r)).join("")}
    </dl>`;
}

const TERM_FIELDS = [
  ["You pay first", "Retention", "uint64", "Insurance company (cedent)"],
  ["Helper companies pay up to", "Layer limit", "uint64", "Insurance company (cedent)"],
  ["Total cover for whole agreement", "Aggregate limit", "uint64", "Insurance company (cedent)"],
  ["Total cover left", "Remaining aggregate limit", "uint64", "Insurance company (cedent)"],
  ["Extra premium after claim", "Reinstatement premium rate", "uint16", "Insurance company (cedent)"],
  ["Total money locked up", "Total collateral", "uint64", "Insurance company (cedent)"],
  ["Total money paid back so far", "Total recoveries", "uint64", "Insurance company (cedent)"],
  ["Extra premium still owed", "Premium owed", "uint64", "Insurance company (cedent)"],
];

function handleRow(label, tech, handle, kind, who, allowed = []) {
  const zero = !handle || handle === ZERO_HANDLE;
  const btn = zero
    ? `<button class="btn btn-ghost btn-small" type="button" data-decrypt-none="${esc(label)}">Not set yet</button>`
    : kind === "public"
      ? `<button class="btn btn-ghost btn-small" type="button" data-decrypt-public="${esc(handle)}" data-label="${esc(label)}" data-kind="${esc(kind)}">Show yes/no answer</button>`
      : `<button class="btn btn-ghost btn-small" type="button" data-decrypt-user="${esc(handle)}" data-label="${esc(label)}" data-kind="${esc(kind)}" data-allowed="${esc(allowed.join(","))}" data-who="${esc(who)}">Show my number</button>`;
  return `<div class="handle-row">
    <div class="handle-meta"><strong>${esc(label)}</strong><span class="tech-label">${esc(tech)}</span><span>Who can open it: ${esc(who)}</span>
    <code class="mono break">${zero ? "— not set yet" : esc(handle)}</code></div>
    <div class="handle-action">${btn}<p class="handle-result" role="status" aria-live="polite"></p></div>
  </div>`;
}

async function loadHandles() {
  const t = state.treaty;
  if (!t) return;
  const box = $("handles-result");
  box.innerHTML = '<p class="empty-state">Reading hidden numbers…</p>';
  try {
    const [termsHex, placementHex, solvencyHex] = await Promise.all([
      ethCall(CONFIG.layerline, encodeCall(SEL.treatyTerms, ["uint"], [t.id])),
      ethCall(CONFIG.layerline, encodeCall(SEL.placementBit, ["uint"], [t.id])),
      ethCall(CONFIG.layerline, encodeCall(SEL.solvencyBit, ["uint"], [t.id])),
    ]);
    const tw = words(termsHex);
    let html = "<h4>Agreement numbers <span class=\"tech-inline\">Treaty terms</span></h4>" +
      TERM_FIELDS.map(([label, tech, kind, who], i) => handleRow(label, tech, wBytes32(tw[i]), kind, who, ["cedent"])).join("");
    html += "<h4>Yes/no checks <span class=\"tech-inline\">Compliance bits</span></h4>" +
      handleRow("Ready to start?", "Placement bit — shares total 100% and locked money covers the limit", wBytes32(words(placementHex)[0]), "public", "Everyone") +
      handleRow("Enough money locked up?", "Solvency bit — collateral covers remaining limit", wBytes32(words(solvencyHex)[0]), "bool", "Money checker (auditor)", ["auditor"]);

    const me = t.reinsurers.find((r) => sameAddr(r, state.account));
    if (me) {
      const posHex = await ethCall(CONFIG.layerline, encodeCall(SEL.positionOf, ["uint", "address"], [t.id, me]));
      const pw = words(posHex);
      html += "<h4>Your helper-company position <span class=\"tech-inline\">Reinsurer position</span></h4>" +
        `<p class="card-sub">Share sent: ${wBool(pw[1]) ? "yes" : "no"} · Money locked up: ${wBool(pw[2]) ? "yes" : "no"}</p>` +
        handleRow("My share", "Reinsurer share", wBytes32(pw[3]), "uint16", "You", ["reinsurer"]) +
        handleRow("My money locked up", "My collateral", wBytes32(pw[4]), "uint64", "You", ["reinsurer"]) +
        handleRow("Claims I have paid", "My paid losses", wBytes32(pw[5]), "uint64", "You", ["reinsurer"]) +
        handleRow("Extra premium owed to me", "My premium receivable", wBytes32(pw[6]), "uint64", "You", ["reinsurer"]);
    } else {
      html += '<p class="fineprint">Connect as a helper company on this agreement to see your own hidden numbers here.</p>';
    }
    if (state.claim && state.claim.treatyId === t.id) html += claimHandlesHtml(state.claim);
    box.innerHTML = html;
    wireDecryptButtons(box);
  } catch (err) {
    box.innerHTML = '<p class="empty-state">Could not read hidden numbers: ' + esc(friendlyError(err)) + "</p>";
  }
}

function claimHandlesHtml(c) {
  return "<h4>Claim " + esc(c.claimId) + (c.settled ? " · paid" : " · not paid yet") + "</h4>" +
    `<p class="card-sub">Claim document fingerprint: <code class="mono break">${esc(c.documentHash)}</code> <span class="tech-inline">Document hash</span></p>` +
    handleRow("Total claim amount", "Claim amount", c.claimAmount, "uint64", "Insurance company & claim checker", ["cedent","adjuster"]) +
    handleRow("Money that should be paid back", "Intended recovery", c.intendedRecovery, "uint64", "Insurance company (cedent)", ["cedent"]) +
    handleRow("Money actually worked out", "Actual recovery", c.actualRecovery, "uint64", "Insurance company (cedent)", ["cedent"]) +
    handleRow("Money sent back", "Recovery transferred", c.recovery, "uint64", "Insurance company (cedent)", ["cedent"]) +
    handleRow("Extra premium after claim", "Reinstatement premium", c.reinstatementPremium, "uint64", "Insurance company (cedent)", ["cedent"]) +
    handleRow("Claim paid?", "Settled bit", c.settledBit, "public", "Everyone") +
    (c.myPayment
      ? handleRow("My claim payment", "Reinsurer claim payment", c.myPayment, "uint64", "You (helper company)", ["reinsurer"])
      : "");
}

async function loadClaim() {
  if (!state.treaty) {
    $("treaty-message").textContent = "Open an agreement first, then open a claim on it.";
    return;
  }
  const claimId = ($("claim-id").value || "1").trim();
  if (!/^\d+$/.test(claimId) || BigInt(claimId) < 1n) {
    $("treaty-message").textContent = "Claim number must be a whole number of 1 or more.";
    return;
  }
  $("treaty-message").textContent = "Opening Claim " + claimId + "…";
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
        "Claim " + claimId + " has not been worked out on Agreement " + state.treaty.id + " yet. The claim checker starts it with “Work out claim”. ";
      await loadHandles();
      return;
    }
    const me = state.treaty.reinsurers.find((r) => sameAddr(r, state.account));
    if (me) {
      const payHex = await ethCall(CONFIG.layerline, encodeCall(SEL.claimPaymentOf, ["uint", "address", "uint"], [state.treaty.id, me, claimId]));
      c.myPayment = wBytes32(words(payHex)[0]);
    }
    state.claim = c;
    $("treaty-message").textContent = "Claim " + claimId + " opened (" + (c.settled ? "paid" : "in progress") + ").";
    await loadHandles();
    renderActions();
  } catch (err) {
    $("treaty-message").textContent = "Could not open claim: " + friendlyError(err);
  }
}

/* ---------------- Zama SDK (lazy CDN) ---------------- */
let zamaModules = null;
async function loadZama(statusEl) {
  if (zamaModules) return zamaModules;
  if (statusEl) statusEl.textContent = "Preparing secure hiding…";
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
      if (statusEl) statusEl.textContent = "Still preparing secure hiding…";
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
      "Secure hiding could not load. Check your connection, refresh the page, and try again. Nothing was sent."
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
      onProgress("Secure hiding/opening is still working. This can take a little while on the test network.");
  },
});

async function encryptValue(type, value, statusEl, label = "this amount") {
  requireWallet("hiding this amount");
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const client = await freshFhevmClient();
      if (statusEl) statusEl.textContent = "Hiding " + label + " securely with Zama" +
        (attempt > 1 ? " (try " + attempt + " of 3)" : "") +
        ". This can take seconds to minutes — please keep this page open.";
      const result = await client.encryptValue({
        value: { type, value },
        contractAddress: CONFIG.layerline,
        userAddress: state.account,
        options: relayerOptions((m) => statusEl && (statusEl.textContent = m)),
      });
      if (!result || !result.encryptedValue || !result.inputProof)
        throw new Error("Secure hiding returned an incomplete result for " + label + ".");
      return { handle: result.encryptedValue, proof: result.inputProof };
    } catch (err) {
      lastError = err;
      if (/user rejected|denied|4001/i.test((err && err.message) || "")) throw err;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 5000));
    }
  }
  const why = friendlyError(lastError);
  throw new Error("Hiding " + label + " failed after 3 tries. " +
    (why.startsWith("Something went wrong")
      ? "The secure hiding service (Zama relayer) did not answer properly."
      : why) +
    " Nothing was sent. Tap the button again — it will retry from where it stopped.");
}

async function getPermit(statusEl) {
  requireWallet("opening a hidden number");
  if (state.permit && sameAddr(state.permit.account, state.account)) return state.permit;
  const { viem, viemChains } = await loadZama();
  const client = await freshFhevmClient();
  if (statusEl) statusEl.textContent = "Asking your wallet for permission to open your hidden number. No transaction, no funds move.";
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
  if (typeof v === "boolean") return v ? "Yes ✓" : "No";
  const n = BigInt(v);
  if (kind === "uint64") {
    const dollars = Number(n) / 10 ** CONFIG.tokenDecimals;
    return "$" + dollars.toLocaleString("en-US", { maximumFractionDigits: 6 }) + " test dollars (" + n.toString() + " smallest units)";
  }
  if (kind === "uint16") return (Number(n) / 100).toString() + "% (" + n.toString() + " bps)";
  return n.toString();
}

async function decryptUser(handle, label, kind, resultEl, allowed = [], who = "") {
  try {
    requireWallet("opening a hidden number");
    if (allowed.length && state.treaty) {
      const t = state.treaty;
      const mine = [];
      if (sameAddr(state.account, t.cedent)) mine.push("cedent");
      if (sameAddr(state.account, t.adjuster)) mine.push("adjuster");
      if (sameAddr(state.account, t.auditor)) mine.push("auditor");
      if (t.reinsurers.some((r) => sameAddr(state.account, r))) mine.push("reinsurer");
      if (!allowed.some((a) => mine.includes(a))) {
        resultEl.textContent = "This number is not yours to open. Only " + who +
          " can open it. Your wallet is " + (mine.length ? "a different party on this agreement" : "not part of this agreement") +
          ", so no signature was requested.";
        return;
      }
    }
    resultEl.textContent = "Preparing permission…";
    const permit = await getPermit(resultEl);
    const client = await freshFhevmClient();
    resultEl.textContent = "Opening “" + label + "” for your wallet…";
    const clear = await client.decryptValue({
      encryptedValue: handle,
      contractAddress: CONFIG.layerline,
      transportKeyPair: permit.transportKeyPair,
      signedPermit: permit.signedPermit,
      options: relayerOptions((m) => (resultEl.textContent = m)),
    });
    resultEl.innerHTML = "<strong>🔓 " + esc(formatClear(kind, clear)) + "</strong>";
    log("Opened “" + esc(label) + "” for " + esc(short(state.account)) + ".");
  } catch (err) {
    resultEl.textContent = "Could not open it: " + friendlyError(err);
    log("Opening “" + esc(label) + "” failed: " + esc(friendlyError(err)), "error");
  }
}

async function decryptPublic(handle, label, resultEl) {
  try {
    resultEl.textContent = "Opening the public yes/no answer for “" + label + "” (no wallet needed)…";
    const client = await freshFhevmClient();
    const clear = await client.decryptPublicValue({
      encryptedValue: handle,
      options: relayerOptions((m) => (resultEl.textContent = m)),
    });
    resultEl.innerHTML = "<strong>🔓 " + esc(formatClear("bool", clear)) + "</strong> (public yes/no answer)";
    log("Opened public yes/no answer “" + esc(label) + "”.");
  } catch (err) {
    resultEl.textContent = "Could not open the yes/no answer: " + friendlyError(err);
    log("Opening yes/no answer “" + esc(label) + "” failed: " + esc(friendlyError(err)), "error");
  }
}

function wireDecryptButtons(root) {
  root.querySelectorAll("[data-decrypt-user]").forEach((btn) =>
    btn.addEventListener("click", () =>
      decryptUser(btn.dataset.decryptUser, btn.dataset.label, btn.dataset.kind,
        btn.closest(".handle-row").querySelector(".handle-result"),
        (btn.dataset.allowed || "").split(",").filter(Boolean), btn.dataset.who || "")));
  root.querySelectorAll("[data-decrypt-public]").forEach((btn) =>
    btn.addEventListener("click", () =>
      decryptPublic(btn.dataset.decryptPublic, btn.dataset.label,
        btn.closest(".handle-row").querySelector(".handle-result"))));
  root.querySelectorAll("[data-decrypt-none]").forEach((btn) =>
    btn.addEventListener("click", () => {
      btn.closest(".handle-row").querySelector(".handle-result").textContent =
        "“" + btn.dataset.decryptNone + "” has not been set yet, so there is nothing to open.";
    }));
}

/* ---------------- transactions ---------------- */
async function sendTx(to, data, label, statusEl) {
  requireWallet(label);
  if (statusEl) statusEl.textContent = "Checking this step first, before your wallet opens…";
  try {
    await rpc("eth_call", [{ from: state.account, to, data, value: "0x0" }, "latest"]);
  } catch (err) {
    if (err.rpcError) throw new Error(decodeRevert(err) ||
      "The program rejected this step before your wallet opened. Nothing was sent.");
    /* Transport failure during the check: let the wallet try; it will
       surface its own specific error rather than a generic page error. */
  }
  try {
    const [gasHex, priceHex, balHex] = await Promise.all([
      rpc("eth_estimateGas", [{ from: state.account, to, data, value: "0x0" }]),
      rpc("eth_gasPrice", []),
      rpc("eth_getBalance", [state.account, "latest"]),
    ]);
    const needed = BigInt(gasHex) * BigInt(priceHex);
    const balance = BigInt(balHex);
    if (balance < needed)
      throw new Error("Not enough test BNB for the network fee: this wallet has about " +
        (Number(balance) / 1e18).toFixed(5) + " tBNB and this step needs about " +
        (Number(needed) / 1e18).toFixed(5) + " tBNB. Get free BSC testnet (97) BNB from a faucet, then try again. Nothing was sent.");
  } catch (err) {
    if (/Not enough test BNB/.test(err.message || "")) throw err;
    if (err.rpcError) throw new Error(decodeRevert(err) ||
      "The program rejected this step before your wallet opened. Nothing was sent.");
  }
  if (statusEl) statusEl.textContent = "Opening your wallet: " + label + " on the test network. Check it before approving.";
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
            ? "Confirmed ✓ " + link + " (record " + BigInt(receipt.blockNumber).toString() + "). Refreshing…"
            : "Transaction failed ✗ " + link + " — the program rejected it; nothing changed.";
        log(label + (ok ? " confirmed." : " reverted."), ok ? "ok" : "error");
        await refreshLive();
        if (state.treaty) await loadTreaty(state.treaty.id, { quiet: true });
        await refreshBalance();
        return { hash, ok, receipt };
      }
    } catch { /* keep polling */ }
  }
  if (statusEl) statusEl.innerHTML = "Still waiting after 3 minutes: " + link + " — check BscScan. This page will not claim success without confirmation.";
  return { hash, ok: null };
}

const dollarsToBase = (v, label = "dollar amount") => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error("Enter a " + label + " of $0 or more.");
  if (n > 1e12) throw new Error("Enter a smaller " + label + " — that amount is too large for this program.");
  return BigInt(Math.round(n * 10 ** CONFIG.tokenDecimals));
};

/* ---------------- role actions ---------------- */
function actionBlock(title, tech, desc, inner) {
  return `<div class="action-block"><h4>${esc(title)}<span class="tech-label">${esc(tech)}</span></h4><p class="card-sub">${desc}</p>${inner}
    <p class="sim-status action-status" role="status" aria-live="polite"></p></div>`;
}

function renderActions() {
  const box = $("actions-result");
  if (!box) return;
  if (!state.account) {
    box.innerHTML = '<p class="empty-state">Connect a wallet, then open an agreement. Your part decides which actions appear. Creating an agreement below only needs a connected wallet.</p>';
    return;
  }
  if (state.chainId !== CONFIG.chainId) {
    box.innerHTML = '<p class="empty-state">Wrong test network (' + esc(state.chainId) + '). Switch to BSC testnet (97) — actions stay blocked until then.</p>';
    return;
  }
  if (!state.treaty) {
    box.innerHTML = '<p class="empty-state">No agreement opened. Open one in the Agreement tab — or create an agreement below' +
      (state.treatyCount === 0n ? " (none exist right now)." : ".") + "</p>";
    return;
  }
  const t = state.treaty;
  const role = roleOf(state.account);
  const claimId = /^\d+$/.test(($("claim-id").value || "1").trim()) ? $("claim-id").value.trim() : "1";
  const reinsurerOptions = t.reinsurers
    .map((r, i) => `<option value="${esc(r)}">Helper company ${i + 1} (reinsurer) · ${esc(short(r))}</option>`).join("");
  let html = `<p class="card-sub">Agreement #${esc(t.id)} · ${esc(STATUS[t.status])} · you are <strong>${esc(role)}</strong>.</p>`;

  if (role && role.startsWith("Insurance company") && t.status === 0) {
    html += actionBlock("Check agreement is ready", "Submit placement",
      "The program checks helper shares add up to 100% and locked money covers the maximum. It publishes only a yes/no answer. Every helper company must send its share and lock money first.",
      `<button class="btn btn-primary" type="button" data-action="submit-placement">Check it is ready</button>`);
  }
  if (role && role.startsWith("Insurance company") && t.status === 1) {
    html += actionBlock("Start agreement", "Finalise placement",
      "Opens the public yes/no answer and records it. Anyone may send this step; the proof cannot be forged.",
      `<button class="btn btn-primary" type="button" data-action="finalise-placement">Start agreement</button>`);
  }
  if (role && role.startsWith("Insurance company") && t.status === 2) {
    html += actionBlock("Close agreement", "Close treaty",
      "Only an active agreement can be closed. This is final.",
      `<button class="btn btn-ghost" type="button" data-action="close-treaty">Close agreement</button>`);
  }
  if (role && role.startsWith("Helper company") && t.status === 0) {
    html += actionBlock("Send my hidden share", "Submit encrypted reinsurer share",
      "Enter your share as a percent, for example 30 means 30%. It is hidden before sending; rivals never see it.",
      `<div class="inline-form"><label><span class="plain-label">My share (%)</span><span class="tech-label">Converted to bps</span> <input type="number" min="0.01" max="100" step="0.01" value="30" data-input="share-percent"></label>
       <button class="btn btn-primary" type="button" data-action="submit-share">Hide &amp; send share</button></div>`);
    html += actionBlock("Lock up my money", "Submit encrypted collateral · cUSDC",
      "Step 1 lets Layerline move your test money for 1 hour. It is time-limited but <strong>unlimited in amount</strong>, so use a disposable test wallet. Step 2 hides the amount and locks it up. You need test money first.",
      `<div class="inline-form"><label><span class="plain-label">Money to lock up ($)</span><span class="tech-label">Collateral</span> <input type="number" min="0" step="any" value="450" data-input="collateral-usd"></label></div>
       <div class="btn-row"><button class="btn btn-ghost" type="button" data-action="set-operator">1 · Allow for 1 hour</button>
       <button class="btn btn-primary" type="button" data-action="submit-collateral">2 · Hide &amp; lock up money</button></div>`);
  }
  if (role && role.startsWith("Claim checker") && t.status === 2) {
    html += actionBlock("Work out claim", "Calculate claim · phase 1",
      "Hide the total claim amount and let the program work out money paid back. Claim number is currently " + esc(claimId) + ".",
      `<div class="form-grid"><label><span class="plain-label">Claim document name</span><span class="tech-label">Document label · only its fingerprint is recorded</span> <input type="text" value="layerline-demo-claim-${esc(claimId)}" data-input="claim-label"></label>
       <label><span class="plain-label">Total claim amount ($)</span><span class="tech-label">Ground-up loss</span> <input type="number" min="0" step="any" value="850" data-input="claim-usd"></label></div>
       <button class="btn btn-primary" type="button" data-action="calculate-claim">Hide claim &amp; work it out</button>`);
    html += actionBlock("Finish claim payment", "Finalise claim · phase 3",
      "After every helper company has paid its share: update total cover left, work out extra premium, and send money back to the insurance company.",
      `<button class="btn btn-primary" type="button" data-action="finalise-claim">Finish Claim ${esc(claimId)}</button>`);
  }
  if (role && role.startsWith("Money checker")) {
    html += `<p class="empty-state">Money checker: open the “Enough money locked up?” yes/no answer in the Agreement tab. You cannot open the amounts in this version.</p>`;
  }
  /* Permissionless phases: anyone may relay them, but only when the claim
     is actually at that phase — otherwise say why instead of a dead button. */
  const claimHere = state.claim && state.claim.treatyId === t.id && state.claim.claimId === claimId;
  if (!claimHere) {
    html += `<p class="empty-state">Claim payment steps appear after you open Claim ${esc(claimId)} in the Agreement tab, so this page knows which phase it is at.</p>`;
  } else if (!state.claim.settled) {
    html += actionBlock("Pay one helper company’s share", "Settle reinsurer share · phase 2 · anyone may relay",
    "Pays that helper company’s hidden share of Claim " + esc(claimId) + " from its locked-up money. Repeat for each helper company.",
    `<div class="inline-form"><label><span class="plain-label">Helper company</span><span class="tech-label">Reinsurer</span> <select data-input="settle-reinsurer">${reinsurerOptions}</select></label>
     <button class="btn btn-ghost" type="button" data-action="settle-share">Pay this share</button></div>`);
  }
  if (claimHere && state.claim.settled) {
    html += actionBlock("Record extra-premium share", "Record reinstatement premium share · phase 4 · anyone may relay",
    "Records that helper company’s share of extra premium for Claim " + esc(claimId) + " after payment is finished.",
    `<div class="inline-form"><label><span class="plain-label">Helper company</span><span class="tech-label">Reinsurer</span> <select data-input="premium-reinsurer">${reinsurerOptions}</select></label>
     <button class="btn btn-ghost" type="button" data-action="record-premium">Record extra-premium share</button></div>`);
  }
  if (t.status !== 0 && role && role.startsWith("Helper company"))
    html += `<p class="empty-state">Share and locked-money steps are finished for this agreement — it is already ${esc(STATUS[t.status].toLowerCase())}.</p>`;
  if (t.status === 3)
    html += `<p class="empty-state">This agreement is closed. No further actions are available.</p>`;

  box.innerHTML = html;
  box.querySelectorAll("[data-action]").forEach((btn) =>
    btn.addEventListener("click", () => runAction(btn)));
}

async function runAction(btn) {
  const block = btn.closest(".action-block");
  const statusEl = block.querySelector(".action-status");
  const input = (name) => block.querySelector(`[data-input="${name}"]`)?.value;
  const t = state.treaty;
  const claimId = ($("claim-id").value || "1").trim();
  if (!/^\d+$/.test(claimId) || BigInt(claimId) < 1n) { statusEl.textContent = "Claim number must be a whole number of 1 or more."; return; }
  btn.disabled = true;
  try {
    requireWallet("this action");
    switch (btn.dataset.action) {
      case "submit-placement":
        await sendTx(CONFIG.layerline, encodeCall(SEL.submitPlacement, ["uint"], [t.id]), "Check agreement is ready", statusEl);
        break;
      case "finalise-placement": {
        statusEl.textContent = "Opening the public yes/no answer: is the agreement ready to start?";
        const hex = await ethCall(CONFIG.layerline, encodeCall(SEL.placementBit, ["uint"], [t.id]));
        const handle = wBytes32(words(hex)[0]);
        if (handle === ZERO_HANDLE) throw new Error("This agreement has not been checked as ready yet. Do that step first.");
        const client = await freshFhevmClient();
        const dec = await client.decryptPublicValuesWithSignatures({
          encryptedValues: [handle],
          options: relayerOptions((m) => (statusEl.textContent = m)),
        });
        const placed = dec.clearValues[0].value;
        if (typeof placed !== "boolean") throw new Error("Secure service did not return a clear yes/no answer.");
        statusEl.textContent = "Ready to start: " + (placed ? "yes" : "no") + ". Recording the proof…";
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.finalisePlacement, ["uint", "bool", "bytes", "bytes"],
            [t.id, placed, dec.checkSignaturesArgs.abiEncodedCleartexts, dec.checkSignaturesArgs.decryptionProof]),
          "Start agreement", statusEl);
        break;
      }
      case "close-treaty":
        if (!window.confirm("Close Agreement " + t.id + "? This is final.")) {
          statusEl.textContent = "Cancelled — nothing sent.";
          break;
        }
        await sendTx(CONFIG.layerline, encodeCall(SEL.closeTreaty, ["uint"], [t.id]), "Close agreement", statusEl);
        break;
      case "submit-share": {
        const sharePercent = Number(input("share-percent"));
        const bps = Math.round(sharePercent * 100);
        if (!Number.isFinite(sharePercent) || sharePercent <= 0 || sharePercent > 100 || Math.abs(sharePercent * 100 - bps) > 1e-9)
          throw new Error("Enter your share as a percent above 0 and up to 100, with at most 2 decimal places.");
        const enc = await encryptValue("uint16", bps, statusEl, "your share");
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.submitShare, ["uint", "bytes32", "bytes"], [t.id, enc.handle, enc.proof]),
          "Send my hidden share", statusEl);
        break;
      }
      case "set-operator": {
        const until = Math.floor(Date.now() / 1000) + 3600;
        await sendTx(CONFIG.token,
          encodeCall(SEL.setOperator, ["address", "uint"], [CONFIG.layerline, until]),
          "Allow Layerline for 1 hour", statusEl);
        break;
      }
      case "submit-collateral": {
        const isOpHex = await ethCall(CONFIG.token,
          encodeCall(SEL.isOperator, ["address", "address"], [state.account, CONFIG.layerline]));
        if (!wBool(words(isOpHex)[0]))
          throw new Error("Layerline does not have permission yet. Do step 1 first, then try again. Nothing was sent.");
        const amount = dollarsToBase(input("collateral-usd"));
        const enc = await encryptValue("uint64", amount, statusEl, "your locked-up money");
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.submitCollateral, ["uint", "bytes32", "bytes"], [t.id, enc.handle, enc.proof]),
          "Lock up my money", statusEl);
        break;
      }
      case "calculate-claim": {
        const { viem } = await loadZama(statusEl);
        const label = (input("claim-label") || "").trim();
        if (!label) throw new Error("Give the claim a document name. Only its fingerprint is recorded, not the document.");
        const docHash = viem.keccak256(viem.stringToBytes(label));
        const amount = dollarsToBase(input("claim-usd"));
        const enc = await encryptValue("uint64", amount, statusEl, "the claim amount");
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.calculateClaim, ["uint", "uint", "bytes32", "bytes32", "bytes"],
            [t.id, claimId, docHash, enc.handle, enc.proof]),
          "Work out Claim " + claimId, statusEl);
        break;
      }
      case "settle-share":
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.settleClaimShare, ["uint", "uint", "address"], [t.id, claimId, input("settle-reinsurer")]),
          "Pay helper-company share for Claim " + claimId, statusEl);
        break;
      case "finalise-claim":
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.finaliseClaim, ["uint", "uint"], [t.id, claimId]),
          "Finish Claim " + claimId, statusEl);
        break;
      case "record-premium":
        await sendTx(CONFIG.layerline,
          encodeCall(SEL.recordPremiumShare, ["uint", "uint", "address"], [t.id, claimId, input("premium-reinsurer")]),
          "Record extra-premium share for Claim " + claimId, statusEl);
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
  statusEl.textContent = "Hiding your claim amount securely…";
  try {
    requireWallet("hiding the claim amount");
    const dollars = Number($("enc-value").value);
    if (!Number.isFinite(dollars) || dollars <= 0)
      throw new Error("Enter a claim amount above $0.");
    const started = Date.now();
    await encryptValue("uint64", dollarsToBase(dollars), statusEl, "your claim amount");
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    const shown = dollars.toLocaleString("en-US", { maximumFractionDigits: 6 });
    statusEl.textContent = "Hidden ✓ Your $" + shown + " claim amount is now private. No transaction was sent and no funds moved.";
    $("enc-result").innerHTML =
      `<dl class="field-list compact">
         <div><dt>Claim amount</dt><dd>$${esc(shown)}</dd></div>
         <div><dt>Result</dt><dd>Hidden and ready to use privately</dd></div>
       </dl>`;
    log("Claim amount hidden successfully (" + secs + "s).");
  } catch (err) {
    $("enc-result").innerHTML = "";
    statusEl.textContent = friendlyError(err);
    log("Hiding claim amount failed: " + esc(friendlyError(err)), "error");
  } finally {
    btn.disabled = false;
  }
}

async function createTreaty() {
  const statusEl = $("create-status");
  const btn = $("create-treaty-btn");
  btn.disabled = true;
  try {
    requireWallet("creating an agreement");
    const adjuster = $("ct-adjuster").value.trim();
    const auditor = $("ct-auditor").value.trim();
    const reinsurers = $("ct-reinsurers").value.split(/[\s,]+/).filter(Boolean);
    if (!isAddr(adjuster)) throw new Error("Claim checker wallet must be a valid 0x address.");
    if (!isAddr(auditor)) throw new Error("Money checker wallet must be a valid 0x address.");
    if (reinsurers.length < 2 || reinsurers.length > 10)
      throw new Error("Add 2–10 helper-company wallet addresses, separated by commas or spaces.");
    if (!reinsurers.every(isAddr)) throw new Error("Every helper-company wallet must be a valid 0x address.");
    if (reinsurers.some((r) => sameAddr(r, state.account)))
      throw new Error("You are the insurance company, so you cannot also be a helper company on your own agreement.");
    if (new Set(reinsurers.map((r) => r.toLowerCase())).size !== reinsurers.length)
      throw new Error("Helper-company wallet addresses must all be different.");
    if (sameAddr(adjuster, auditor)) throw new Error("Claim checker and money checker must be different wallets.");
    if (sameAddr(adjuster, state.account) || sameAddr(auditor, state.account))
      throw new Error("You are the insurance company, so claim checker and money checker must be other wallets.");
    if (reinsurers.some((r) => sameAddr(r, adjuster) || sameAddr(r, auditor)))
      throw new Error("Helper companies must be different wallets from the claim checker and money checker.");
    const retentionUsd = Number($("ct-retention").value);
    const limitUsd = Number($("ct-limit").value);
    const aggregateUsd = Number($("ct-aggregate").value);
    if (!Number.isFinite(retentionUsd) || retentionUsd < 0)
      throw new Error("You pay first must be $0 or more.");
    if (!Number.isFinite(limitUsd) || limitUsd <= 0)
      throw new Error("Helper companies pay up to must be above $0.");
    if (!Number.isFinite(aggregateUsd) || aggregateUsd < limitUsd)
      throw new Error("Total cover for the whole agreement must be at least the helper-companies-pay-up-to amount.");
    const premiumPercent = Number($("ct-premium").value);
    const premiumBps = Math.round(premiumPercent * 100);
    if (!Number.isFinite(premiumPercent) || premiumPercent < 0 || premiumPercent > 100 || Math.abs(premiumPercent * 100 - premiumBps) > 1e-9)
      throw new Error("Enter extra premium as a percent from 0 to 100, with at most 2 decimal places.");

    const steps = [
      ["you pay first", "uint64", dollarsToBase($("ct-retention").value)],
      ["helper companies pay up to", "uint64", dollarsToBase($("ct-limit").value)],
      ["total cover", "uint64", dollarsToBase($("ct-aggregate").value)],
      ["extra premium percent", "uint16", premiumBps],
    ];
    const cacheKey = [state.account, adjuster, auditor, reinsurers.join(","), retentionUsd, limitUsd, aggregateUsd, premiumBps].join("|");
    if (!state.createCache || state.createCache.key !== cacheKey)
      state.createCache = { key: cacheKey, encrypted: [] };
    const encrypted = state.createCache.encrypted;
    for (let i = encrypted.length; i < steps.length; i++) {
      statusEl.textContent = `Hiding ${steps[i][0]} (${i + 1}/4) securely… if this takes too long, nothing is sent.`;
      encrypted.push(await encryptValue(steps[i][1], steps[i][2], statusEl, steps[i][0]));
    }
    statusEl.textContent = "All four numbers are hidden. Opening your wallet to create the agreement…";
    const data = encodeCall(
      SEL.createTreaty,
      ["address", "address", "address[]", "bytes32", "bytes", "bytes32", "bytes", "bytes32", "bytes", "bytes32", "bytes"],
      [adjuster, auditor, reinsurers,
       encrypted[0].handle, encrypted[0].proof,
       encrypted[1].handle, encrypted[1].proof,
       encrypted[2].handle, encrypted[2].proof,
       encrypted[3].handle, encrypted[3].proof]
    );
    const { ok } = await sendTx(CONFIG.layerline, data, "Create protection agreement", statusEl);
    if (ok) {
      state.createCache = null;
      statusEl.textContent = "Agreement created ✓ Opening it in the Agreement tab…";
      if (state.treatyCount !== null) {
        $("treaty-id").value = (state.treatyCount).toString();
        location.hash = "treaty";
        await loadTreaty(state.treatyCount);
      }
    }
  } catch (err) {
    statusEl.textContent = friendlyError(err);
    log("Create agreement failed: " + esc(friendlyError(err)), "error");
  } finally {
    btn.disabled = false;
  }
}

/* ---------------- wiring ---------------- */
function copyText(text, statusEl, label) {
  const done = () => statusEl && (statusEl.textContent = "Copied " + label + ": " + text);
  const fallback = () => {
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
    if (ok) done();
    else if (statusEl) statusEl.textContent = "Copy did not work here — long-press to copy: " + text;
  };
  if (navigator.clipboard && navigator.clipboard.writeText)
    navigator.clipboard.writeText(text).then(done).catch(fallback);
  else fallback();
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
      location.hash = "try";
      renderWallet("Already connected as " + state.account + " on chain " + state.chainId + ". Your actions are in Step 3 below.");
    } else connectWallet();
  });
  $("wallet-connect-2").addEventListener("click", () => {
    if (state.account && state.chainId !== CONFIG.chainId) $("wallet-switch").click();
    else if (state.account) renderWallet("Already connected as " + state.account + ". Hide an amount in Step 2, or do your part in Step 3.");
    else connectWallet();
  });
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
    if (state.treaty) await loadTreaty(state.treaty.id, { quiet: true });
  });
  $("copy-contract").addEventListener("click", () =>
    copyText(CONFIG.layerline, $("copy-contract-status"), "program address"));
  $("copy-contract-2").addEventListener("click", () =>
    copyText(CONFIG.layerline, $("copy-status"), "program address"));
  $("load-treaty").addEventListener("click", () => {
    const id = $("treaty-id").value.trim();
    if (!/^\d+$/.test(id) || BigInt(id) < 1n) {
      $("treaty-message").textContent = "Agreement number must be a whole number of 1 or more.";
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
    renderWallet("No wallet found in this browser. You can still read agreements; connect from a wallet app to act.");
  }

  renderWallet();
  refreshLive();
  log("Page ready. Checking live agreements on the test network…");
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();

"use strict";

/* Layerline no-wallet tour.
   Seeded, fictional data. This simulates authorised decrypt in the browser;
   the real contract, wallet and Zama decrypt live in live.js. */

const ATTACHMENT = 5_000_000;
const LIMIT = 10_000_000;
const SHARES = { A: 0.40, B: 0.35, C: 0.25 };
const PREMIUM = 620_000;

const money = (n) =>
  n >= 1_000_000
    ? "$" + (n / 1_000_000).toFixed(2).replace(/\.?0+$/, "") + "m"
    : "$" + Math.round(n).toLocaleString("en-US");

const payoutFor = (loss) => Math.min(Math.max(loss - ATTACHMENT, 0), LIMIT);

/* Illustrative ciphertext placeholder — deterministic so the demo is stable.
   This is NOT encryption and must never be presented as real ciphertext. */
function fakeCipher(label, value) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  const s = label + ":" + value;
  for (let i = 0; i < s.length; i++) {
    h1 = Math.imul(h1 ^ s.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 + s.charCodeAt(i) * (i + 7), 0x85ebca6b) >>> 0;
  }
  const hex = (h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")).slice(0, 12);
  return "🔒 euint64·0x" + hex + "…";
}

const proofRefFor = (loss) =>
  "LL-PROOF-0042-" + fakeCipher("proof", loss).replace(/[^0-9a-f]/g, "").slice(0, 8).toUpperCase();

/* ---------- Role switcher ---------- */
const LOCKED = "🔒 encrypted";
const ROLES = {
  public: {
    kicker: "Anyone with the link",
    name: "Public view",
    badge: "No decrypt rights",
    summary:
      "The public can confirm this treaty exists, what layer it covers, and that a claim settled — and nothing about the money.",
    fields: [
      ["Treaty / layer", "$10m xs $5m · Active", ""],
      ["Ground-up loss", LOCKED, "locked"],
      ["Total layer payout", LOCKED, "locked"],
      ["Panel shares", LOCKED, "locked"],
      ["Premium", LOCKED, "locked"],
      ["Settlement proof", "CLM-0042 · settled ✓", "open"],
    ],
    footnote: "Competitors watching the chain learn that Layerline settled a claim. They do not learn its size.",
    insightTitle: "What the public can still check",
    insight: [
      "The treaty and its layer are real and active",
      "A settlement happened, and when",
      "The rules applied were $10m xs $5m",
      "No amounts were published to prove it",
    ],
    callout: "transparency about the process, privacy about the numbers.",
  },
  cedent: {
    kicker: "Northgate Insurance (seeded)",
    name: "Cedent view",
    badge: "Authorised · own treaty",
    summary:
      "The insurer that bought the cover sees its own loss and its total recovery. It does not need — and does not get — each reinsurer’s private share.",
    fields: [
      ["Treaty / layer", "$10m xs $5m · Active", ""],
      ["Ground-up loss", "$8.4m", "open"],
      ["Total recovery", "$3.4m", "open"],
      ["Premium paid", money(PREMIUM), "open"],
      ["Individual panel shares", LOCKED, "locked"],
      ["Settlement proof", "CLM-0042 · settled ✓", "open"],
    ],
    footnote: "Northgate keeps the first $5m, recovers the next $3.4m, and its wider book stays off-chain and private.",
    insightTitle: "What the cedent gains",
    insight: [
      "A recovery calculated by contract, not negotiated by spreadsheet",
      "Its loss size is never published to the market",
      "No need to disclose its book to the whole panel",
      "An auditor-ready proof if regulators ask",
    ],
    callout: "the cedent proves the claim without broadcasting it.",
  },
  reinsurer: {
    kicker: "One of three on the panel",
    name: "Reinsurer B view",
    badge: "Authorised · own share only",
    summary:
      "Reinsurer B sees exactly what it must pay and its own share — not the cedent’s loss, not the total payout, and not what A or C are paying.",
    fields: [
      ["Treaty / layer", "$10m xs $5m · Active", ""],
      ["Ground-up loss", LOCKED, "locked"],
      ["Total layer payout", LOCKED, "locked"],
      ["My share", "35%", "open"],
      ["My payout", "$1.19m", "open"],
      ["My premium share", money(PREMIUM * SHARES.B), "open"],
      ["A’s and C’s shares / payouts", LOCKED, "locked"],
    ],
    footnote: "B trusts the $1.19m because the contract calculated it from encrypted inputs under public rules — not because it saw everyone’s numbers.",
    insightTitle: "What Reinsurer B gains",
    insight: [
      "Its bill, with proof the maths followed the treaty",
      "No exposure of its pricing or share to rivals",
      "No access to the cedent’s sensitive loss data",
      "A clean audit trail for its own regulators",
    ],
    callout: "each reinsurer sees its own slice — and only its own slice.",
  },
  auditor: {
    kicker: "Regulator / external auditor",
    name: "Auditor view",
    badge: "Solvency bit only",
    summary:
      "In the deployed contract the auditor decrypts one compliance bit — is collateral enough to cover the remaining limit? — not the amounts. Wider time-boxed amount access is a roadmap item, not a claim about today.",
    fields: [
      ["Treaty / layer", "$10m xs $5m · Active", ""],
      ["Solvency bit", "✓ Solvent (simulated)", "open"],
      ["Ground-up loss", LOCKED, "locked"],
      ["Total layer payout", LOCKED, "locked"],
      ["Panel shares / payouts", LOCKED, "locked"],
      ["Premium", LOCKED, "locked"],
      ["Settlement proof", "CLM-0042 · settled ✓", "open"],
    ],
    footnote: "Privacy here does not mean secrecy from oversight. It means oversight checks solvency without collecting everyone’s numbers.",
    insightTitle: "What the auditor gains",
    insight: [
      "A yes/no solvency answer from encrypted collateral",
      "No standing window into treaty amounts",
      "Public placement and settled bits to cross-check",
      "Roadmap: scoped, time-boxed amount access",
    ],
    callout: "confidential by default, auditable on purpose.",
  },
};

const tabs = [...document.querySelectorAll('[role="tab"][data-role]')];
const panel = document.getElementById("role-panel");

function setRole(role, focusTab = false) {
  const data = ROLES[role];
  if (!data) return;
  tabs.forEach((tab) => {
    const active = tab.dataset.role === role;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    if (active) {
      panel.setAttribute("aria-labelledby", tab.id);
      if (focusTab) tab.focus();
    }
  });
  document.getElementById("role-kicker").textContent = data.kicker;
  document.getElementById("role-name").textContent = data.name;
  document.getElementById("role-badge").textContent = data.badge;
  document.getElementById("role-summary").textContent = data.summary;
  document.getElementById("role-footnote").textContent = data.footnote;
  document.getElementById("insight-title").textContent = data.insightTitle;
  document.getElementById("insight-callout").textContent = data.callout;

  const list = document.getElementById("field-list");
  list.replaceChildren(
    ...data.fields.map(([label, value, cls]) => {
      const row = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = label;
      dd.textContent = value;
      if (cls) dd.className = cls;
      row.append(dt, dd);
      return row;
    })
  );

  const insight = document.getElementById("insight-list");
  insight.replaceChildren(
    ...data.insight.map((text) => {
      const li = document.createElement("li");
      li.textContent = text;
      return li;
    })
  );

  /* Keep the simulator's viewpoint in step with the role switcher. */
  const simRole = document.getElementById("sim-role");
  if (simRole.value !== role) {
    simRole.value = role;
    decrypted = false;
    renderSimulation();
  }
}

tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => setRole(tab.dataset.role));
  tab.addEventListener("keydown", (event) => {
    let next = null;
    if (event.key === "ArrowRight") next = tabs[(i + 1) % tabs.length];
    if (event.key === "ArrowLeft") next = tabs[(i - 1 + tabs.length) % tabs.length];
    if (event.key === "Home") next = tabs[0];
    if (event.key === "End") next = tabs[tabs.length - 1];
    if (next) {
      event.preventDefault();
      setRole(next.dataset.role, true);
    }
  });
});

/* ---------- Settlement simulator ---------- */
const lossRange = document.getElementById("loss-range");
const simRoleSelect = document.getElementById("sim-role");
const simStatus = document.getElementById("sim-status");
let decrypted = false;

/* Which walkthrough fields each role may decrypt in this simulation. */
const DECRYPT_RIGHTS = {
  public: [],
  cedent: ["loss", "above", "payout", "yours"],
  reinsurer: ["payB", "yours"],
  auditor: ["yours"],
};

function plainValues(loss) {
  const payout = payoutFor(loss);
  const role = simRoleSelect.value;
  const yours =
    role === "cedent"
      ? "Recovery " + money(payout)
      : role === "reinsurer"
        ? "You pay " + money(payout * SHARES.B)
        : role === "auditor"
          ? "Solvency bit: ✓ solvent (simulated)"
          : "Nothing — no rights";
  return {
    loss: money(loss),
    above: loss > ATTACHMENT ? "Yes — layer triggered" : "No — within retention",
    payout: money(payout),
    payA: money(payout * SHARES.A),
    payB: money(payout * SHARES.B),
    payC: money(payout * SHARES.C),
    yours,
  };
}

function renderSimulation(message) {
  const loss = Number(lossRange.value);
  const payout = payoutFor(loss);
  const role = simRoleSelect.value;
  const allowed = DECRYPT_RIGHTS[role];
  const plain = plainValues(loss);

  document.getElementById("loss-display").textContent = money(loss);
  document.getElementById("formula-line").innerHTML =
    "min(max(" + money(loss) + " − $5m, $0), $10m) = <strong>" +
    money(payout) + "</strong> layer payout" +
    (loss > ATTACHMENT + LIMIT ? " (capped)" : loss <= ATTACHMENT ? " (retention absorbs it)" : "");

  document.querySelectorAll("[data-field]").forEach((el) => {
    const field = el.dataset.field;
    if (field === "proof") {
      el.textContent = proofRefFor(loss) + " · public";
      el.className = "open";
      return;
    }
    if (decrypted && allowed.includes(field)) {
      el.textContent = "🔓 " + plain[field];
      el.className = "open";
    } else if (decrypted && role !== "public") {
      el.textContent = fakeCipher(field, loss) + " · not yours to decrypt";
      el.className = "locked";
    } else {
      el.textContent = fakeCipher(field, loss);
      el.className = "locked";
    }
  });

  document.getElementById("proof-ref").textContent = proofRefFor(loss);
  if (message) simStatus.textContent = message;
}

lossRange.addEventListener("input", () => {
  decrypted = false;
  renderSimulation("Loss changed — values are encrypted again. Simulate decrypt to reveal what your role may see.");
});

simRoleSelect.addEventListener("change", () => {
  decrypted = false;
  setRole(simRoleSelect.value);
  renderSimulation("Viewpoint changed. Showing encrypted values — nothing decrypted yet.");
});

document.getElementById("decrypt-btn").addEventListener("click", () => {
  const role = simRoleSelect.value;
  decrypted = true;
  const messages = {
    public:
      "Decrypt denied in this simulation: the public has no decrypt rights. The proof stays visible; the amounts do not.",
    cedent:
      "Simulated decrypt complete: as cedent you see the loss and your total recovery — not individual panel shares.",
    reinsurer:
      "Simulated decrypt complete: as Reinsurer B you see only your own payout. Loss, total and rivals’ shares stay encrypted.",
    auditor:
      "Simulated decrypt complete: as auditor you see the solvency bit only. Amounts stay encrypted — that matches the deployed contract.",
  };
  renderSimulation(messages[role]);
});

document.getElementById("reset-btn").addEventListener("click", () => {
  decrypted = false;
  renderSimulation("Reset. Showing encrypted values. Nothing has been decrypted.");
});

/* Contract-address copy is wired in live.js. */

/* Initial paint */
setRole("public");
renderSimulation();

/* ---------- Section menu: one short view at a time ---------- */
(function () {
  var views = ["overview", "treaty", "roles", "proof", "try"];
  var aliases = { top: "overview", live: "treaty", privacy: "roles",
    walkthrough: "roles", how: "overview", main: "overview" };
  function show(name, scroll) {
    if (aliases[name]) name = aliases[name];
    if (views.indexOf(name) === -1) name = "overview";
    views.forEach(function (v) {
      var el = document.querySelector('[data-view="' + v + '"]');
      if (el) el.hidden = v !== name;
    });
    document.querySelectorAll("[data-nav]").forEach(function (a) {
      var on = a.getAttribute("data-nav") === name;
      a.classList.toggle("active", on);
      if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    if (scroll) window.scrollTo({ top: 0, behavior: "instant" });
  }
  function fromHash(scroll) { show(location.hash.replace("#", ""), scroll); }
  window.addEventListener("hashchange", function () { fromHash(true); });
  fromHash(false);
})();

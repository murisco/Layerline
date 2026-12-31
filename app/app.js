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
  return "🔒 hidden value · 0x" + hex + "…";
}

const proofRefFor = (loss) =>
  "LL-PROOF-0042-" + fakeCipher("proof", loss).replace(/[^0-9a-f]/g, "").slice(0, 8).toUpperCase();

/* ---------- Role switcher ---------- */
const LOCKED = "🔒 hidden";
const ROLES = {
  public: {
    kicker: "Anyone with the link",
    name: "Public view",
    badge: "Cannot open amounts",
    summary:
      "The public can confirm this protection agreement exists and that a claim was paid — and nothing about the money.",
    fields: [
      ["Protection agreement", "Treaty / layer", "Helper companies pay up to $10m after insurance pays first $5m · Active", ""],
      ["Total claim amount", "Ground-up loss", LOCKED, "locked"],
      ["Total paid back", "Total layer payout", LOCKED, "locked"],
      ["Helper companies’ shares", "Panel shares", LOCKED, "locked"],
      ["Extra premium", "Reinstatement premium", LOCKED, "locked"],
      ["Proof claim was paid", "Settlement proof", "CLM-0042 · paid ✓", "open"],
    ],
    footnote: "Competitors watching the public record learn that Layerline paid a claim. They do not learn its size.",
    insightTitle: "What the public can still check",
    insight: [
      "The protection agreement is real and active",
      "A claim payment happened, and when",
      "The rule was: insurance pays first $5m, helpers pay up to $10m more",
      "No amounts were published to prove it",
    ],
    callout: "transparency about the process, privacy about the numbers.",
  },
  cedent: {
    kicker: "Northgate Insurance (example)",
    name: "Insurance company view",
    badge: "Can open its own numbers · Cedent",
    summary:
      "The insurance company that bought protection sees its own claim and total money paid back. It does not get each helper company’s private share.",
    fields: [
      ["Protection agreement", "Treaty / layer", "Helpers pay up to $10m after insurance pays first $5m · Active", ""],
      ["Total claim amount", "Ground-up loss", "$8.4m", "open"],
      ["Total paid back", "Total recovery", "$3.4m", "open"],
      ["Extra premium paid", "Reinstatement premium", money(PREMIUM), "open"],
      ["Each helper company’s share", "Individual panel shares", LOCKED, "locked"],
      ["Proof claim was paid", "Settlement proof", "CLM-0042 · paid ✓", "open"],
    ],
    footnote: "Northgate pays the first $5m itself, gets the next $3.4m back, and its wider business stays private.",
    insightTitle: "What the insurance company gains",
    insight: [
      "Money paid back is calculated by the program, not argued over in a spreadsheet",
      "Its claim size is never published to competitors",
      "No need to show its whole business to every helper company",
      "Proof ready if the money checker or regulator asks",
    ],
    callout: "the insurance company proves the claim without broadcasting it.",
  },
  reinsurer: {
    kicker: "One of three helper companies",
    name: "Helper company B view",
    badge: "Can open its own share only · Reinsurer B",
    summary:
      "Helper company B sees exactly what it must pay and its own share — not the insurance company’s claim, not the total paid back, and not what A or C are paying.",
    fields: [
      ["Protection agreement", "Treaty / layer", "Helpers pay up to $10m after insurance pays first $5m · Active", ""],
      ["Total claim amount", "Ground-up loss", LOCKED, "locked"],
      ["Total paid back", "Total layer payout", LOCKED, "locked"],
      ["My share", "Reinsurer share", "35%", "open"],
      ["My payment", "My payout", "$1.19m", "open"],
      ["My extra-premium share", "Reinstatement premium share", money(PREMIUM * SHARES.B), "open"],
      ["A’s and C’s shares / payments", "Other panel shares", LOCKED, "locked"],
    ],
    footnote: "B can trust the $1.19m because the program calculated it from hidden numbers under public rules — not because it saw everyone’s numbers.",
    insightTitle: "What helper company B gains",
    insight: [
      "Its bill, with proof the maths followed the agreement",
      "No exposure of its pricing or share to rivals",
      "No access to the insurance company’s sensitive claim data",
      "A clean record for its own regulators",
    ],
    callout: "each helper company sees its own slice — and only its own slice.",
  },
  auditor: {
    kicker: "Regulator / outside money checker",
    name: "Money checker view",
    badge: "Yes/no answer only · Auditor · solvency bit",
    summary:
      "The money checker can open one yes/no answer — is enough money locked up to cover what is left? — not the amounts. Wider temporary access is a future idea, not a claim about today.",
    fields: [
      ["Protection agreement", "Treaty / layer", "Helpers pay up to $10m after insurance pays first $5m · Active", ""],
      ["Enough money locked up?", "Solvency bit", "✓ Yes (practice example)", "open"],
      ["Total claim amount", "Ground-up loss", LOCKED, "locked"],
      ["Total paid back", "Total layer payout", LOCKED, "locked"],
      ["Helper shares / payments", "Panel shares / payouts", LOCKED, "locked"],
      ["Extra premium", "Reinstatement premium", LOCKED, "locked"],
      ["Proof claim was paid", "Settlement proof", "CLM-0042 · paid ✓", "open"],
    ],
    footnote: "Privacy here does not mean hiding from oversight. It means oversight can check there is enough money without collecting everyone’s numbers.",
    insightTitle: "What the money checker gains",
    insight: [
      "A yes/no answer about locked-up money, without seeing amounts",
      "No permanent window into agreement amounts",
      "Public active/paid yes-no records to cross-check",
      "Future: limited, temporary amount access",
    ],
    callout: "private by default, checkable on purpose.",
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
    ...data.fields.map(([label, tech, value, cls]) => {
      const row = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      const plain = document.createElement("span");
      plain.className = "plain-label";
      plain.textContent = label;
      const small = document.createElement("span");
      small.className = "tech-label";
      small.textContent = tech;
      dt.append(plain, small);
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
      ? "Money paid back " + money(payout)
      : role === "reinsurer"
        ? "You pay " + money(payout * SHARES.B)
        : role === "auditor"
          ? "Enough money locked up? ✓ Yes (practice example)"
          : "Nothing — cannot open amounts";
  return {
    loss: money(loss),
    above: loss > ATTACHMENT ? "Yes — helper companies pay the extra" : "No — insurance company pays it all",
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
    "Claim " + money(loss) + " − insurance pays first $5m = <strong>" +
    money(payout) + "</strong> paid back by helper companies" +
    (loss > ATTACHMENT + LIMIT ? " (maximum reached)" : loss <= ATTACHMENT ? " (insurance pays it all)" : "");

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
      el.textContent = fakeCipher(field, loss) + " · not yours to open";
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
  renderSimulation("Claim amount changed — numbers are hidden again. Tap “Show what I can see”.");
});

simRoleSelect.addEventListener("change", () => {
  decrypted = false;
  setRole(simRoleSelect.value);
  renderSimulation("Viewpoint changed. Numbers are hidden — nothing opened yet.");
});

document.getElementById("decrypt-btn").addEventListener("click", () => {
  const role = simRoleSelect.value;
  decrypted = true;
  const messages = {
    public:
      "Blocked in this practice example: the public cannot open amounts. The proof stays visible; the amounts do not.",
    cedent:
      "Practice result: as the insurance company, you see the claim and total money paid back — not each helper company’s share.",
    reinsurer:
      "Practice result: as helper company B, you see only your own payment. Claim, total and rivals’ shares stay hidden.",
    auditor:
      "Practice result: as the money checker, you see only the yes/no answer. Amounts stay hidden — that matches the live program.",
  };
  renderSimulation(messages[role]);
});

document.getElementById("reset-btn").addEventListener("click", () => {
  decrypted = false;
  renderSimulation("Reset. Numbers are hidden. Nothing has been opened.");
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

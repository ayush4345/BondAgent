/* ═══════════════════════════════════════════════════════════
   BONDAGENT — ledger client
   No entrance animations. Transitions only on data change.
   ═══════════════════════════════════════════════════════════ */

const API = location.origin;
const USDC = 1_000_000;

const fmt = (u) => {
  const n = Number(u) / USDC;
  return n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(Math.round(n * 10) / 10);
};

const $ = (id) => document.getElementById(id);

async function api(path, body) {
  const r = await fetch(API + path, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : {});
  return r.json();
}

/* ── Agent line ── */
function renderAgent(agent) {
  const rel = agent.reliability.deliverPct;
  $("agent-rel").textContent = rel + "%";
  $("rel-fill").style.width = rel + "%";
  $("agent-ens").textContent = agent.ens;
  $("stat-delivered").textContent = agent.stats.delivered;
  $("stat-missed").textContent = agent.stats.missed;
  $("stat-bond").textContent = fmt(agent.nextBond.amount) + " USDC";
  $("stat-fee").textContent = (agent.feeBps / 100) + "%";
  $("mode-text").textContent = agent.contract === "demo-mode" ? "demo" : "live · testnet";
}

/* ── Ledger rows ── */
function stateLabel(status) {
  if (status === "DELIVERED") return ["done", "delivered"];
  if (status === "MISSED") return ["miss", "missed"];
  if (status === "SETTLED") return ["", "settled"];
  if (status === "LOCKED") return ["", "open for stakes"];
  return ["", status.toLowerCase()];
}

function renderJobs(jobs) {
  const el = $("markets");

  if (!jobs.length) {
    el.innerHTML = `
      <div class="empty">
        <div class="display">Nothing on the books.</div>
        <p>Post a job and the market opens — the agent locks its bond, and the stakers set the odds.</p>
      </div>`;
    return;
  }

  el.innerHTML = jobs.map((j) => {
    const d = j.implied.deliverPct;
    const m = 100 - d;
    const [cls, label] = stateLabel(j.status);
    const leader = d >= m;
    const deadline = new Date(j.deadline * 1000).toLocaleTimeString([], {
      hour: "2-digit", minute: "2-digit"
    });

    return `<div class="job-row">
      <span class="id">${j.jobId}</span>
      <span class="q">Will the agent deliver?
        <span class="state ${cls}">${label}</span>
      </span>
      <span class="r"><span class="pct ${leader ? "deliver" : "miss"}">${leader ? d : m}%</span></span>
      <span class="r pool">${fmt(j.pools.deliver)}</span>
      <span class="r pool">${fmt(j.pools.miss)}</span>
      <span class="r deadline">${deadline}</span>
      <span class="odds"><span class="d" style="width:${d}%"></span></span>
    </div>`;
  }).join("");
}

/* ── Activity ── */
const seenEvents = new Set();

function addEvent(kind, text, time) {
  const el = $("activity");
  const key = text + (time || "");
  if (seenEvents.has(key)) return;
  seenEvents.add(key);

  const marks = { ok: "+", bad: "−", info: "·" };
  const div = document.createElement("div");
  div.className = "event";
  div.innerHTML = `
    <span class="mark ${kind}">${marks[kind] || "·"}</span>
    <span>${text}</span>
    ${time ? `<span class="time">${time}</span>` : ""}`;
  el.prepend(div);
  while (el.children.length > 30) el.removeChild(el.lastChild);
}

/* ── Refresh ── */
let prevOdds = {};

async function refresh() {
  try {
    const agent = await api("/api/agent");
    renderAgent(agent);

    const { jobs } = await api("/api/jobs");

    for (const j of jobs) {
      const prev = prevOdds[j.jobId];
      if (prev !== undefined && prev !== j.implied.deliverPct && j.status === "LOCKED") {
        addEvent("info", `<b>№${j.jobId}</b> odds moved to ${j.implied.deliverPct}/${100 - j.implied.deliverPct}`);
      }
      prevOdds[j.jobId] = j.implied.deliverPct;
    }

    const total = jobs.reduce((s, j) => s + j.pools.deliver + j.pools.miss, 0);
    $("feed-sub").textContent = `${jobs.length} job${jobs.length === 1 ? "" : "s"} · ${fmt(total)} USDC staked`;

    renderJobs(jobs);
  } catch (e) {
    console.error(e);
  }
}

/* ── Actions ── */
async function newJob() {
  const r = await api("/api/job", { buyer: "dashboard-user", deadlineSeconds: 300, specURI: "ipfs://dashboard-job" });
  if (!r.x402) return;
  const id = r.x402.jobId;
  addEvent("info", `<b>№${id}</b> posted — payment requested`,
    new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
  await api(`/api/job/${id}/payment-confirmation`, { txHash: "0xdashboard" });
  await api(`/api/job/${id}/lock-bond`, { seller: "bondagent.eth" });
  addEvent("ok", `<b>№${id}</b> bond locked, escrow open`);
  refresh();
}

async function stakePrompt(side) {
  const { jobs } = await api("/api/jobs");
  const open = jobs.filter((j) => j.status === "LOCKED" || j.status === "OPEN");
  if (!open.length) { alert("No open jobs. Post one first."); return; }
  const jobId = prompt(`Stake on ${side.toLowerCase()} — job №? (${open.map((j) => j.jobId).join(", ")})`);
  if (!jobId) return;
  const amount = prompt("Amount in USDC?", "25");
  if (!amount) return;
  const r = await api(`/api/job/${jobId}/stake`, { staker: "dashboard-user", side, amount: Number(amount) });
  if (r.error) { alert(r.error); return; }
  addEvent(side === "DELIVER" ? "ok" : "bad", `<b>${amount} USDC</b> on ${side.toLowerCase()} — №${jobId}`);
  refresh();
}

async function resolvePrompt() {
  const { jobs } = await api("/api/jobs");
  if (!jobs.length) { alert("No jobs to settle."); return; }
  const jobId = prompt("Job № to settle?", jobs.map((j) => j.jobId).join(", "));
  if (!jobId) return;
  const delivered = confirm("Did the agent deliver?\n\nOK — confirm delivery\nCancel — claim the timeout");
  const path = delivered ? `/api/job/${jobId}/confirm` : `/api/job/${jobId}/claim-timeout`;
  const r = await api(path, {});
  if (r.settlement) {
    const s = r.settlement;
    addEvent(s.outcome === "DELIVERED" ? "ok" : "bad", `<b>№${jobId}</b> settled — ${s.outcome.toLowerCase()}`);
    const lines = [`Settled: ${s.outcome}`];
    for (const [who, v] of Object.entries(s.escrow)) lines.push(`  ${who}: ${fmt(v)} USDC`);
    for (const [who, v] of Object.entries(s.market)) lines.push(`  ${who}: ${fmt(v)} USDC`);
    lines.push(`  fee: ${fmt(s.fee)} USDC`);
    alert(lines.join("\n"));
  } else alert(r.error || "see console");
  refresh();
}

/* ── Walkthrough scenes ── */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function narrate(html) {
  const el = $("narration");
  const div = document.createElement("div");
  div.className = "nl";
  div.innerHTML = `<span>${html}</span>`;
  el.appendChild(div);
  el.scrollTop = el.scrollHeight;
}

const say = async (t) => { narrate(t); await sleep(1600); };

async function autoDemo(scene) {
  $("narration").innerHTML = "";

  if (scene === 1) {
    await say("A buyer agent pays for a job — the 402 handshake, no login.");
    const r = await api("/api/job", { buyer: "buyer-agent-1", deadlineSeconds: 600, specURI: "ipfs://audit-report" });
    await say(`<b>402:</b> pay ${fmt(r.x402.amount)} USDC, memo job-${r.x402.jobId}.`);
    const id = r.x402.jobId;
    await api(`/api/job/${id}/payment-confirmation`, { txHash: "0xdemo1" });
    const lock = await api(`/api/job/${id}/lock-bond`, {});
    await say(`The agent locks a <b>${fmt(lock.job.bond)} USDC bond</b> — ${lock.bondQuote.multiplier}× off its own record.`);
    await api(`/api/job/${id}/stake`, { staker: "bull", side: "DELIVER", amount: 100 });
    await api(`/api/job/${id}/stake`, { staker: "bull2", side: "DELIVER", amount: 50 });
    await api(`/api/job/${id}/stake`, { staker: "hedger", side: "MISS", amount: 50 });
    await say("Stakers price it: 150 on deliver, 50 on miss — odds 75/25.");
    await api(`/api/job/${id}/proof`, { artifact: "audit-report.json" });
    await say("Delivery proof anchored to the HCS topic, consensus-timestamped.");
    const s = await api(`/api/job/${id}/confirm`, {});
    await say("Buyer confirms. Settled.");
    const st = s.settlement;
    if (st) {
      await say(`Seller collects <b>${fmt(st.escrow["bondagent.eth"] || 0)}</b> (price + bond). Winners paid, fee ${fmt(st.fee)}.`);
    }
    await say("Reliability priced by people with money at stake.");
  } else {
    await say("Scene 2: the job times out. No bot runs — the refund is pull-based.");
    const r = await api("/api/job", { buyer: "buyer-agent-2", deadlineSeconds: 1, graceSeconds: 1, specURI: "ipfs://data-feed" });
    const id = r.x402.jobId;
    await api(`/api/job/${id}/payment-confirmation`, { txHash: "0xdemo2" });
    const lock = await api(`/api/job/${id}/lock-bond`, {});
    await say(`New job, bond repriced to <b>${fmt(lock.job.bond)} USDC</b>.`);
    await api(`/api/job/${id}/stake`, { staker: "insurer", side: "MISS", amount: 60 });
    await api(`/api/job/${id}/stake`, { staker: "fan", side: "DELIVER", amount: 40 });
    await say("The insurer hedges with 60 on miss. The fan bets 40 on deliver.");
    await sleep(3200);
    await api(`/api/job/${id}/claim-timeout`, {});
    await say("Deadline passes. Anyone calls the timeout. Missed.");
    await say("Buyer refunded <b>price + bond</b>. Insurer paid 60 + 38. Fan lost 40.");
    await say("The bond did its job.");
  }
  refresh();
}

refresh();
setInterval(refresh, 3000);

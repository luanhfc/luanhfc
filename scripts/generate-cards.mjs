// Gera os cards do README (estatísticas, linguagens e streak) como SVG,
// usando a API GraphQL do GitHub. Sem dependências externas.
//
// Uso: GITHUB_TOKEN=... node scripts/generate-cards.mjs <usuario> <pasta-de-saida>

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [login, outDir = "dist"] = process.argv.slice(2);
const token = process.env.GITHUB_TOKEN;
if (!login || !token) {
  console.error("Uso: GITHUB_TOKEN=... node generate-cards.mjs <usuario> [saida]");
  process.exit(1);
}

async function gql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(JSON.stringify(json.errors ?? json));
  return json.data;
}

// ---------- dados ----------

const { user } = await gql(
  `query($login: String!) {
    user(login: $login) {
      name login createdAt
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      publicRepos: repositories(ownerAffiliations: OWNER, privacy: PUBLIC) { totalCount }
      repositories(ownerAffiliations: OWNER, isFork: false, first: 100) {
        nodes {
          nameWithOwner stargazerCount
          languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
            edges { size node { name color } }
          }
        }
      }
      # Repositórios de outros donos (ex.: organizações) em que houve contribuição.
      # Os privados só aparecem se o token tiver acesso a eles.
      repositoriesContributedTo(
        first: 100
        includeUserRepositories: false
        contributionTypes: [COMMIT, PULL_REQUEST, PULL_REQUEST_REVIEW, REPOSITORY]
      ) {
        nodes {
          nameWithOwner isFork
          languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
            edges { size node { name color } }
          }
        }
      }
      contributionsCollection {
        totalCommitContributions
        totalPullRequestContributions
        restrictedContributionsCount
      }
    }
  }`,
  { login },
);

// Calendário de contribuições ano a ano, desde a criação da conta.
const days = [];
const start = new Date(user.createdAt);
const now = new Date();
for (let from = new Date(start); from < now; ) {
  const to = new Date(Math.min(now.getTime(), new Date(from).setFullYear(from.getFullYear() + 1) - 1));
  const data = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) {
          contributionCalendar { weeks { contributionDays { date contributionCount } } }
        }
      }
    }`,
    { login, from: from.toISOString(), to: to.toISOString() },
  );
  for (const w of data.user.contributionsCollection.contributionCalendar.weeks)
    days.push(...w.contributionDays);
  from = new Date(to.getTime() + 1);
}

// Remove datas repetidas entre janelas e ordena.
const byDate = new Map(days.map((d) => [d.date, d.contributionCount]));
const calendar = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b));

// ---------- cálculos ----------

const stars = user.repositories.nodes.reduce((s, r) => s + r.stargazerCount, 0);
const cc = user.contributionsCollection;
const totalAllTime = calendar.reduce((s, [, n]) => s + n, 0);

const langTotals = new Map();
const langRepos = new Map(
  [...user.repositories.nodes, ...user.repositoriesContributedTo.nodes.filter((r) => !r.isFork)].map((r) => [
    r.nameWithOwner,
    r,
  ]),
);
for (const repo of langRepos.values())
  for (const { size, node } of repo.languages.edges) {
    const cur = langTotals.get(node.name) ?? { size: 0, color: node.color ?? "#8b949e" };
    cur.size += size;
    langTotals.set(node.name, cur);
  }
const langs = [...langTotals.entries()]
  .map(([name, v]) => ({ name, ...v }))
  .sort((a, b) => b.size - a.size)
  .slice(0, 6);
const langSum = langs.reduce((s, l) => s + l.size, 0) || 1;

// Streak: o dia de hoje sem contribuição ainda não quebra a sequência.
let longest = { len: 0, start: null, end: null };
let run = { len: 0, start: null };
for (const [date, n] of calendar) {
  if (n > 0) {
    run = run.len ? { len: run.len + 1, start: run.start } : { len: 1, start: date };
    if (run.len > longest.len) longest = { len: run.len, start: run.start, end: date };
  } else run = { len: 0, start: null };
}
const today = calendar.at(-1)?.[0];
let current = { len: 0, start: null, end: null };
{
  let i = calendar.length - 1;
  if (i >= 0 && calendar[i][1] === 0) i--; // hoje ainda pode ganhar contribuição
  const end = i >= 0 ? calendar[i][0] : today;
  while (i >= 0 && calendar[i][1] > 0) {
    current = { len: current.len + 1, start: calendar[i][0], end };
    i--;
  }
}

// ---------- SVG ----------

const T = {
  bg: "#0d1117",
  border: "#30363d",
  title: "#58a6ff",
  text: "#c9d1d9",
  muted: "#8b949e",
  accent: "#39d353",
  fire: "#ff9a1f",
};
const FONT = "'Segoe UI', Ubuntu, 'Helvetica Neue', Sans-Serif";
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => n.toLocaleString("pt-BR");
const meses = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const fmtDate = (iso) => {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${meses[m - 1]} ${y}`;
};
const range = (a, b) => (!a ? "sem sequência ativa" : a === b ? fmtDate(a) : `${fmtDate(a)} – ${fmtDate(b)}`);

const card = (w, h, label, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">
<title>${esc(label)}</title>
<style>
  text { font-family: ${FONT}; }
  .t { font-size: 17px; font-weight: 600; fill: ${T.title}; }
  .l { font-size: 13px; fill: ${T.text}; }
  .v { font-size: 13px; font-weight: 700; fill: ${T.text}; }
  .m { font-size: 11px; fill: ${T.muted}; }
  .fade { opacity: 0; animation: fade .6s ease-out forwards; }
  @keyframes fade { to { opacity: 1; } }
</style>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="6" fill="${T.bg}" stroke="${T.border}"/>
${body}
</svg>
`;

const displayName = user.name || user.login;

function statsCard() {
  const rows = [
    ["⭐", "Estrelas recebidas", stars],
    ["📝", "Commits (último ano)", cc.totalCommitContributions],
    ["🔀", "Pull requests", user.pullRequests.totalCount],
    ["📦", "Repositórios públicos", user.publicRepos.totalCount],
    ["🟩", "Contribuições (total)", totalAllTime],
  ];
  const body = [
    `<text x="24" y="34" class="t">Estatísticas de ${esc(displayName)}</text>`,
    ...rows.map(
      ([icon, label, value], i) => `<g class="fade" style="animation-delay:${150 + i * 120}ms" transform="translate(24 ${66 + i * 25})">
  <text class="l">${icon}  ${esc(label)}:</text>
  <text x="300" class="v" text-anchor="end">${fmt(value)}</text>
</g>`,
    ),
  ].join("\n");
  return card(340, 200, `Estatísticas de ${displayName} no GitHub`, body);
}

function langsCard() {
  const W = 340;
  const barW = W - 48;
  let x = 24;
  const bar = langs
    .map((l) => {
      const w = (l.size / langSum) * barW;
      const r = `<rect x="${x.toFixed(2)}" y="50" width="${w.toFixed(2)}" height="8" fill="${l.color}"/>`;
      x += w;
      return r;
    })
    .join("");
  const items = langs
    .map((l, i) => {
      const col = i % 2, row = Math.floor(i / 2);
      const pct = ((l.size / langSum) * 100).toFixed(1).replace(".", ",");
      return `<g class="fade" style="animation-delay:${150 + i * 100}ms" transform="translate(${24 + col * 150} ${84 + row * 26})">
  <circle cx="5" cy="-4" r="5" fill="${l.color}"/>
  <text x="16" class="l">${esc(l.name)} <tspan class="m">${pct}%</tspan></text>
</g>`;
    })
    .join("\n");
  const body = `<text x="24" y="34" class="t">Linguagens mais usadas</text>
<clipPath id="r"><rect x="24" y="50" width="${barW}" height="8" rx="4"/></clipPath>
<g clip-path="url(#r)">${bar || `<rect x="24" y="50" width="${barW}" height="8" fill="${T.border}"/>`}</g>
${items || `<text x="24" y="90" class="m">Nenhuma linguagem encontrada.</text>`}`;
  return card(W, 200, "Linguagens mais usadas", body);
}

function streakCard() {
  const W = 690, col = W / 3;
  const block = (i, value, label, sub, color) => `<g class="fade" style="animation-delay:${150 + i * 150}ms" transform="translate(${col * i + col / 2} 0)">
  <text y="82" text-anchor="middle" style="font-size:32px;font-weight:700;fill:${color}">${fmt(value)}</text>
  <text y="112" text-anchor="middle" class="l" style="font-weight:600">${esc(label)}</text>
  <text y="134" text-anchor="middle" class="m">${esc(sub)}</text>
</g>`;
  const body = `<line x1="${col}" y1="40" x2="${col}" y2="150" stroke="${T.border}"/>
<line x1="${col * 2}" y1="40" x2="${col * 2}" y2="150" stroke="${T.border}"/>
${block(0, totalAllTime, "Contribuições totais", `${fmtDate(calendar[0]?.[0])} – hoje`, T.text)}
${block(1, current.len, "🔥 Sequência atual", range(current.start, current.end), T.fire)}
${block(2, longest.len, "Maior sequência", range(longest.start, longest.end), T.accent)}`;
  return card(W, 190, "Sequência de contribuições", body);
}

await mkdir(outDir, { recursive: true });
await Promise.all([
  writeFile(join(outDir, "stats.svg"), statsCard()),
  writeFile(join(outDir, "top-langs.svg"), langsCard()),
  writeFile(join(outDir, "streak.svg"), streakCard()),
]);
console.log(
  `ok: ${langRepos.size} repositórios nas linguagens, ${totalAllTime} contribuições, streak atual ${current.len}, maior ${longest.len}, ${langs.length} linguagens`,
);

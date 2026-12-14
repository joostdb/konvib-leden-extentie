// Background service worker: zoekt FAVV-actoren op via FoodWeb
// (https://www.foodweb.be/operator/Public/SearchOperator.aspx).
// Dit moet in de worker gebeuren (en niet in de pagina): foodweb.be stuurt
// geen CORS-headers, dus een fetch vanuit het content script wordt geblokkeerd.
//
// Werkwijze per zoekopdracht (getest dec 2026):
//  1) GET de zoekpagina → ASP.NET hidden fields (__VIEWSTATE, __EVENTVALIDATION, …)
//  2) POST met Denomination (=naam) + de Opzoeken-knop
//  3) resultaattabel parsen: nummer (gepunt) + naam + interne operator-id
//
// Belangrijk (getest):
// - FoodWeb bewaart namen meestal als "Achternaam Voornaam", KonVIB als
//   "Voornaam Achternaam" → beide volgordes proberen (max. 2 verzoeken).
// - DE stadfilter NIET gebruiken: het adres van particulieren is "Privé" en
//   wordt niet meegefilterd — met City-filter verdwijnen juist de echte
//   particuliere imkers uit de resultaten (getest met "De Bock Joost").
// - FoodWeb toont per actor vaak twee nummers: het OP Uniek Nr (begint
//   doorgaans met 9 voor personen, 2 voor bedrijven) en het LNO-nummer
//   (begint meestal met 0). De chips in de UI labelen dat.

"use strict";

const SEARCH_URL =
  "https://www.foodweb.be/operator/Public/SearchOperator.aspx?language=nl";
const PREFIX = "ctl00$MainContentPlaceHolder$";

function decodeEntities(s) {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

// ASP.NET hidden inputs uitlezen (geen DOMParser in service workers).
function extractHiddenFields(html) {
  const out = {};
  const tagRe = /<input[^>]*type="hidden"[^>]*>/gi;
  for (const tag of html.match(tagRe) || []) {
    const name = /(?:^|\s)name="([^"]*)"/.exec(tag);
    const value = /(?:^|\s)value="([^"]*)"/.exec(tag);
    if (name && value) out[name[1]] = decodeEntities(value[1]);
  }
  return out;
}

// Resultaatrijen: <a href="ViewOperator.aspx?Id=…">0.004.995.619</a></td><td>NAAM</td>
function parseResultaten(html) {
  const rows = [];
  const re =
    /<a[^>]*href="ViewOperator\.aspx\?Id=(\d+)"[^>]*>\s*([0-9.]{9,14})\s*<\/a>\s*<\/td>\s*<td>\s*([^<]+?)\s*<\/td>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    rows.push({
      operatorId: m[1],
      opNr: m[2],            // gepunt, bv. 0.004.995.619
      opNrRaw: m[2].replace(/\./g, ""), // 10 cijfers, zoals in de FAVV-CSV
      naam: m[3].trim(),
    });
    if (rows.length >= 20) break;
  }
  return rows;
}

async function zoekEenmalig(denom) {
  const formRes = await fetch(SEARCH_URL, { credentials: "include" });
  if (!formRes.ok) throw new Error(`FoodWeb onbereikbaar (HTTP ${formRes.status})`);
  const formHtml = await formRes.text();

  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(extractHiddenFields(formHtml))) {
    body.append(k, v);
  }
  body.append(`${PREFIX}Denomination`, denom);
  body.append(`${PREFIX}Search`, "Opzoeken");

  const res = await fetch(SEARCH_URL, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  if (!res.ok) throw new Error(`FoodWeb-zoekopdracht mislukt (HTTP ${res.status})`);
  return parseResultaten(await res.text());
}

// Operatorpagina (ViewOperator.aspx): bevat geen activiteiten voor
// particulieren, maar de Koppeling(en)-tabel wel het gelinkte nummer mét de
// FAVV-gemeente: <tr><td>9.004.913.064</td><td>is controlepunt van</td>
// <td><a…>0.004.913.063</a></td><td>Eke</td>…
function parseOperatorPagina(html) {
  const rijRe =
    /<tr[^>]*>\s*<td>\s*([\d.]{9,14})\s*<\/td>\s*<td>([^<]*)<\/td>\s*<td>\s*<a[^>]*>\s*([\d.]{9,14})\s*<\/a>\s*<\/td>\s*<td>\s*([^<]*?)\s*<\/td>/gi;
  let m;
  let gemeente = null;
  const nummers = [];
  while ((m = rijRe.exec(html)) !== null) {
    nummers.push(m[1].replace(/\./g, ""), m[3].replace(/\./g, ""));
    const g = m[4].trim();
    if (g && !gemeente) gemeente = g;
  }
  return gemeente ? { gemeente, nummers } : null;
}

async function haalOperatorInfo(operatorId) {
  const url = `https://www.foodweb.be/operator/Public/ViewOperator.aspx?Id=${operatorId}`;
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) return null;
  return parseOperatorPagina(await res.text());
}

function normaliseer(s) {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Beste match eerst: exacte naammatch wint, daarna het aantal naamdelen
// (in welke volgorde) dat in de resultaatnaam voorkomt.
function rangschik(rows, naam) {
  const normNaam = normaliseer(naam);
  const tokens = normNaam.split(" ").filter(Boolean);
  const tokensOmgedraaid = [...tokens.slice(1), tokens[0]].join(" ");
  const gescoord = rows.map((r) => {
    const rn = normaliseer(r.naam);
    let score = tokens.filter((d) => rn.includes(d)).length;
    if (rn === normNaam || rn === tokensOmgedraaid) score += 1000; // exacte match
    return { ...r, score };
  });
  gescoord.sort((a, b) => b.score - a.score);
  return gescoord;
}

async function foodwebZoek({ naam, gemeente }) {
  const tokens = (naam || "").trim().split(/\s+/).filter(Boolean);
  const omgedraaid =
    tokens.length > 1 ? [...tokens.slice(1), tokens[0]].join(" ") : null;

  const pogingen = [];
  if (omgedraaid) pogingen.push(omgedraaid); // "De Bock Joost" vóór "Joost De Bock"
  pogingen.push(naam);

  let laatste = [];
  for (const denom of pogingen.slice(0, 2)) {
    const rows = await zoekEenmalig(denom);
    if (rows.length) {
      // Topkandidaten verrijken met de FAVV-gemeente van hun operatorpagina
      const gerangschikt = rangschik(rows, naam).slice(0, 5);
      const verrijkt = [];
      for (const r of gerangschikt) {
        const info = await haalOperatorInfo(r.operatorId).catch(() => null);
        verrijkt.push({
          ...r,
          favvGemeente: info ? info.gemeente : null,
          linkedNummers: info ? info.nummers : null, // alle nummers van deze actor
        });
      }
      return { rows: ordenMetGemeente(verrijkt, gemeente), zoekterm: denom };
    }
    laatste = rows;
  }
  return { rows: [], zoekterm: pogingen[0] || naam };
}

// Exacte naammatch blijft bovenaan; daarna voorrang voor kandidaten waarvan
// de FAVV-gemeente overeenkomt met de woonplaats van het lid (let op: die
// kunnen afwijken — filteren op gemeente mag dus niet, alleen sorteren).
function ordenMetGemeente(rows, gemeente) {
  const norm = (s) => (s || "").trim().toLowerCase();
  return [...rows].sort((a, b) => {
    const gA = gemeente && a.favvGemeente && norm(a.favvGemeente) === norm(gemeente) ? 1 : 0;
    const gB = gemeente && b.favvGemeente && norm(b.favvGemeente) === norm(gemeente) ? 1 : 0;
    if (gA !== gB) return gB - gA;
    return b.score - a.score;
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== "favvZoek") return;
  foodwebZoek(msg)
    .then((r) => sendResponse({ ok: true, ...r }))
    .catch((e) => sendResponse({ ok: false, fout: String(e?.message || e) }));
  return true; // asynchroon antwoord
});

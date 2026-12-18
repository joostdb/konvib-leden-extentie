// Konvib – snel nieuw lidmaatschap + bijenvolken + FAVV-zoek
// Op /lidmaatschappen/ krijgt elke lidrij:
//  1) knop "+ lidmaatschap": herhaalt het POST-verzoek van de nieuw-pagina
//     (/leden/<ledenid>/lidmaatschappen/nieuw/) met de standaardwaarden;
//  2) invoerveld "volken": aantal bijenvolken van het werkjaar van de rij,
//     opgeslagen zoals /contacten/<contactid>/bijenvolken/<jaar>/bewerken/;
//  3) FAVV-knop achter de naam: zoekt het OP Uniek Nr van de imker via
//     FAVV FoodWeb (naam + gemeente), met PAP "Imker - houden bijen".
//     Het echte FoodWeb-verzoek loopt via de background service worker
//     (CORS), zie background.js.
//
// Geverifieerd tegen de site (dec 2025/2026):
// - rijen linken naar /contacten/<contactid>/; het id in /leden/<id>/…
//   is een apart leden-id → de nieuw-URL staat als link op de contactpagina.
// - de bijenvolken-URL gebruikt direct het contact-id.
// - de contactpagina toont naam (h1), Adres (straat / postcode gemeente / land)
//   en een FAVV-nummer-veld ("-") — als dat gevuld is hoeft er niet gezocht.
// - op elke pagina staan 3 formulieren: organisatie-wisselaar, uitloggen en
//   het inhoudsformulier. Alleen het inhoudsformulier wordt gepost.

(() => {
  "use strict";

  const CONTACT_ID_RE = /\/contacten\/(\d+)(?:\/|$)/;
  const BTN_CLASS = "konvib-nlw-btn";
  const INP_CLASS = "konvib-nlw-inp";
  const SAVE_CLASS = "konvib-nlw-save";
  const FAVV_BTN_CLASS = "konvib-favv-btn";
  const FAVV_WRAP_CLASS = "konvib-favv-wrap";
  const FAVV_RES_CLASS = "konvib-favv-res";
  const FAVV_CHIP_CLASS = "konvib-favv-chip";
  const FAVV_LINK_CLASS = "konvib-favv-link";
  const STYLE_ID = "konvib-nlw-style";
  // Geregistreerde stand per contact+werkjaar, uit het jaaroverzicht
  // (/bijenvolken/?jaar=…) en bijgewerkt na elke eigen opslag.
  const volkenStand = new Map(); // `${contactId}-${jaar}` -> { aantal, datum, multi }
  const volkenInputs = []; // { input, contactId, jaar } — voor bulk-invullen

  // ---------------------------------------------------------------- stijl
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .${BTN_CLASS} {
        display: inline-block;
        margin-left: 6px;
        padding: 1px 8px;
        font: 600 12px/18px system-ui, -apple-system, sans-serif;
        color: #fff;
        background: #16a34a;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        white-space: nowrap;
      }
      .${BTN_CLASS}:hover { background: #15803d; }
      .${BTN_CLASS}:disabled { cursor: wait; opacity: .7; }
      .${BTN_CLASS}.konvib-nlw-ok  { background: #16a34a; }
      .${BTN_CLASS}.konvib-nlw-err { background: #dc2626; }
      .${INP_CLASS} {
        width: 60px;
        margin-left: 6px;
        padding: 1px 4px;
        font: 12px system-ui, -apple-system, sans-serif;
        border: 1px solid #cbd5e1;
        border-radius: 4px;
        box-sizing: border-box;
      }
      .${INP_CLASS}:focus { outline: 2px solid #93c5fd; }
      .${INP_CLASS}.konvib-ok  { border-color: #16a34a; background: #f0fdf4; }
      .${INP_CLASS}.konvib-err { border-color: #dc2626; background: #fef2f2; }
      .${SAVE_CLASS} {
        margin-left: 2px;
        padding: 1px 6px;
        font: 600 12px/18px system-ui, -apple-system, sans-serif;
        color: #fff;
        background: #2563eb;
        border: none;
        border-radius: 4px;
        cursor: pointer;
      }
      .${SAVE_CLASS}:hover { background: #1d4ed8; }
      .${SAVE_CLASS}:disabled { cursor: wait; opacity: .6; }
      .${FAVV_BTN_CLASS} {
        margin-left: 6px;
        padding: 1px 6px;
        font: 600 12px/18px system-ui, -apple-system, sans-serif;
        color: #fff;
        background: #0ea5e9;
        border: none;
        border-radius: 4px;
        cursor: pointer;
        white-space: nowrap;
      }
      .${FAVV_BTN_CLASS}:hover { background: #0284c7; }
      .${FAVV_BTN_CLASS}:disabled { cursor: wait; opacity: .7; }
      .${FAVV_RES_CLASS} {
        margin-left: 6px;
        font: 12px system-ui, -apple-system, sans-serif;
        white-space: nowrap;
      }
      .${FAVV_CHIP_CLASS} {
        display: inline-block;
        margin-right: 3px;
        padding: 1px 6px;
        font: 12px/18px system-ui, -apple-system, sans-serif;
        background: #ecfdf5;
        border: 1px solid #16a34a;
        color: #065f46;
        border-radius: 4px;
        cursor: copy;
      }
      .${FAVV_CHIP_CLASS}.meer { background: #fffbeb; border-color: #d97706; color: #92400e; }
      .${FAVV_CHIP_CLASS}.leeg { background: #f8fafc; border-color: #94a3b8; color: #475569; cursor: default; }
      .${FAVV_CHIP_CLASS}.fout { background: #fef2f2; border-color: #dc2626; color: #991b1b; }
      .${FAVV_LINK_CLASS} { margin-right: 6px; font-size: 11px; }
    `;
    document.head.appendChild(style);
  }

  // ---------------------------------------------------- formulier-helpers
  // Formulieren die op ELKE pagina in de layout staan en dus nooit het doel zijn.
  function isLayoutForm(form) {
    const action = (form.getAttribute("action") || "").toLowerCase();
    return action.includes("/organisatie/wisselen") || action.includes("/logout");
  }

  // Het inhoudsformulier zoeken (niet de wisselaar/uitlog), bij voorkeur met
  // een herkenningsveld erin.
  function findContentForm(doc, markerSelector) {
    const forms = [...doc.querySelectorAll("form")].filter((f) => !isLayoutForm(f));
    return (
      (markerSelector && forms.find((f) => f.querySelector(markerSelector))) ||
      forms.find((f) => f.closest("main")) ||
      forms[0] ||
      null
    );
  }

  // Alle formuliervelden + hun huidige waarden als POST-body.
  function formToParams(form) {
    const data = new URLSearchParams();
    for (const el of form.querySelectorAll("input, select, textarea")) {
      const name = el.name;
      if (!name || el.disabled) continue;
      const type = (el.type || "").toLowerCase();

      if (["submit", "button", "reset", "file", "image"].includes(type)) continue;

      if (type === "checkbox" || type === "radio") {
        if (el.checked) data.append(name, el.value);
        continue;
      }
      if (el.tagName === "SELECT") {
        for (const opt of el.selectedOptions) data.append(name, opt.value);
        continue;
      }
      data.append(name, el.value);
    }
    return data;
  }

  function getCsrfFromCookie() {
    const m = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  }

  function postHeaders(hasToken) {
    const headers = { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" };
    if (!hasToken) {
      const cookieToken = getCsrfFromCookie();
      if (cookieToken) headers["X-CSRFToken"] = cookieToken;
    }
    return headers;
  }

  // Antwoord beoordelen: Django rendert bij validatiefouten de formulier-
  // pagina opnieuw met .errorlist; succes gaat meestal met een redirect.
  function judgePost(postRes, body, isFormPath) {
    const resDoc = new DOMParser().parseFromString(body, "text/html");
    const errors = [...resDoc.querySelectorAll(".errorlist li")]
      .map((li) => li.textContent.trim())
      .filter(Boolean);
    if (!postRes.ok) throw new Error(`POST mislukt (HTTP ${postRes.status})`);
    const landedOnForm = isFormPath(new URL(postRes.url).pathname);
    if (landedOnForm && (errors.length || resDoc.querySelector(".errorlist"))) {
      throw new Error(errors.join(" · ") || "Validatiefout op de server");
    }
    return { redirected: postRes.redirected, url: postRes.url };
  }

  // ------------------------------------------------------------- resolutie
  // De nieuw-URL van een lid staat als link op zijn contactpagina.
  // Het leden-id is niet af te leiden uit het contact-id, dus uitlezen, nooit gokken.
  async function resolveNieuwUrl(contactId) {
    const contactUrl = `${location.origin}/contacten/${contactId}/`;
    const res = await fetch(contactUrl, { credentials: "same-origin" });
    if (!res.ok) throw new Error(`Contactpagina ophalen mislukt (HTTP ${res.status})`);
    const doc = new DOMParser().parseFromString(await res.text(), "text/html");
    const href = [...doc.querySelectorAll('a[href*="/lidmaatschappen/nieuw/"]')]
      .map((a) => a.getAttribute("href"))
      .find((h) => h.startsWith("/leden/"));
    if (!href) throw new Error("Geen 'Nieuw lidmaatschap'-link gevonden op de contactpagina");
    return new URL(href, contactUrl).href;
  }

  // ------------------------------------------------------- knoppen plaatsen
  function contactIdFromHref(href) {
    const m = (href || "").match(CONTACT_ID_RE);
    return m ? m[1] : null;
  }

  // Werkjaar van de rij: het laatste <h2> met een jaartal vóór de rijtabel
  // in documentvolgorde (werkt ongeacht tussenliggende wrappers).
  function yearForRow(row) {
    const table = row.closest("table");
    const jaren = [...document.querySelectorAll("h2")]
      .map((h) => parseInt(h.textContent, 10))
      .filter((n) => !isNaN(n));
    const fallback = jaren.length ? Math.max(...jaren) : null;
    if (!table) return fallback;
    let jaar = null;
    for (const h of document.querySelectorAll("h2")) {
      const n = parseInt(h.textContent, 10);
      if (isNaN(n)) continue;
      if (h.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING) jaar = n;
    }
    return jaar ?? fallback;
  }

  function makeButton(id) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = BTN_CLASS;
    btn.textContent = "+ lidmaatschap";
    btn.title = `Nieuw lidmaatschap aanmaken (standaardwaarden van de nieuw-pagina, bijv. nieuwste werkjaar + Hoofdlid).\nAlt+klik = de nieuw-pagina gewoon openen om zelf te kiezen.`;
    btn.addEventListener("click", async (e) => {
      if (e.altKey) {
        try {
          window.open(await resolveNieuwUrl(id), "_blank");
        } catch {
          window.open(`/contacten/${id}/`, "_blank"); // fallback: handmatig doorklikken
        }
        return;
      }
      handleClick(btn, id);
    });
    return btn;
  }

  // ---------------------------------------------------- bijenvolken-veldje
  function volkenEditUrl(contactId, jaar) {
    return (
      `${location.origin}/contacten/${contactId}/bijenvolken/${jaar}/bewerken/` +
      `?next=${encodeURIComponent(`/bijenvolken/?jaar=${jaar}`)}`
    );
  }

  // Alle geregistreerde aantallen van een werkjaar in één keer ophalen
  // (één request per jaar) zodat de velden meteen zichtbaar gevuld zijn.
  // Leden met meerdere standen worden gemarkeerd: de overzichtskolom toont
  // dan een totaal, en blind stand-0 overschrijven is niet veilig.
  async function laadVolkenOverzicht(jaar) {
    try {
      const res = await fetch(`/bijenvolken/?jaar=${jaar}`, { credentials: "same-origin" });
      if (!res.ok) return;
      const doc = new DOMParser().parseFromString(await res.text(), "text/html");
      for (const rij of doc.querySelectorAll("table tbody tr")) {
        const link = rij.querySelector('a[href^="/contacten/"]');
        const m = link ? (link.getAttribute("href") || "").match(CONTACT_ID_RE) : null;
        if (!m) continue;
        const cellen = rij.cells;
        const aantal = cellen[2] ? cellen[2].textContent.replace(/\s+/g, " ").trim() : "";
        const standenTxt = cellen[3] ? cellen[3].textContent.replace(/\s+/g, " ") : "";
        const datum = cellen[4] ? cellen[4].textContent.trim() : "";
        volkenStand.set(`${m[1]}-${jaar}`, {
          aantal,
          datum,
          multi: /Stand\s*2/i.test(standenTxt),
        });
      }
    } catch {
      /* stil: focus-prefetch blijft als fallback */
    }
  }

  // Vullen van alle bestaande veldjes met de geladen overzichtsdata.
  function vulVolkenInputs() {
    for (const { input, contactId, jaar } of volkenInputs) {
      const stand = volkenStand.get(`${contactId}-${jaar}`);
      if (!stand || input.value !== "") continue;
      if (stand.multi) {
        // totaal in de kolom ≠ stand-1-aantal: niet blind invullen
        if (stand.aantal !== "") input.placeholder = `totaal ${stand.aantal}`;
        continue;
      }
      if (stand.aantal !== "") input.value = stand.aantal;
    }
  }

  // Huidig aantal ophalen zodra het veld focus krijgt (fallback voor leden die
  // niet in het overzicht staan, en voor stand-0 bij meerdere standen).
  async function prefillVolken(input, contactId, jaar) {
    if (input.value !== "") return;
    const key = `${contactId}-${jaar}`;
    const stand = volkenStand.get(key);
    if (stand && !stand.multi && stand.aantal !== "") {
      input.value = stand.aantal;
      return;
    }
    if (input.dataset.loading) return;
    input.dataset.loading = "1";
    try {
      const res = await fetch(volkenEditUrl(contactId, jaar), { credentials: "same-origin" });
      if (!res.ok) {
        input.placeholder = "?";
        return;
      }
      const doc = new DOMParser().parseFromString(await res.text(), "text/html");
      const el = doc.querySelector('input[name="standen-0-aantal_bijenvolken"]');
      const huidig = el ? el.value : "";
      const eerdere = volkenStand.get(key) || {};
      volkenStand.set(key, { ...eerdere, aantal: huidig });
      if (input.value === "") {
        input.placeholder = "";
        input.value = huidig;
      }
    } finally {
      delete input.dataset.loading;
    }
  }

  // Het aantal opslaan: GET formulier → velden + nieuwe waarde → POST,
  // daarna VERIFICIEERD door het formulier opnieuw te lezen. Zo krijgt de
  // gebruiker nooit ten onrechte een ✓ te zien.
  async function saveVolken(input, contactId, jaar) {
    const raw = (input.value || "").trim();
    if (raw === "") return; // leeg veld → niets doen

    const editUrl = volkenEditUrl(contactId, jaar);
    const getRes = await fetch(editUrl, { credentials: "same-origin" });
    if (!getRes.ok) throw new Error(`Formulierpagina ophalen mislukt (HTTP ${getRes.status})`);
    const doc = new DOMParser().parseFromString(await getRes.text(), "text/html");
    const form = findContentForm(doc, 'input[name="standen-0-aantal_bijenvolken"]');
    if (!form) throw new Error("Geen bijenvolkenformulier gevonden");

    const data = formToParams(form);
    data.set("standen-0-aantal_bijenvolken", raw);
    // We registreren wél een aantal: het vinkje "nog geen opgave" mag niet
    // meegaan, anders blijft de server die status aanhouden en verdwijnt het
    // aantal (dit was de oorzaak van "soms niet correct geregistreerd").
    data.delete("nog_geen_opgave");
    const hasToken = !!form.querySelector('input[name="csrfmiddlewaretoken"]');

    const action = new URL(form.getAttribute("action") || editUrl, editUrl).href;
    const postRes = await fetch(action, {
      method: "POST",
      credentials: "same-origin",
      headers: postHeaders(hasToken),
      body: data.toString(),
      referrer: editUrl,
    });
    judgePost(postRes, await postRes.text(), (p) => p.includes("/bewerken/"));

    // Verificatie: opnieuw ophalen en controleren dat de waarde echt staat
    // (en dat het vinkje uit staat).
    const checkRes = await fetch(editUrl, { credentials: "same-origin" });
    if (!checkRes.ok) throw new Error(`Controle na opslaan mislukt (HTTP ${checkRes.status})`);
    const checkDoc = new DOMParser().parseFromString(await checkRes.text(), "text/html");
    const checkForm = findContentForm(checkDoc, 'input[name="standen-0-aantal_bijenvolken"]');
    const checkEl = checkForm
      ? checkForm.querySelector('input[name="standen-0-aantal_bijenvolken"]')
      : null;
    const nogGeen = checkForm
      ? checkForm.querySelector('input[name="nog_geen_opgave"]')
      : null;
    if (!checkEl || checkEl.value !== raw || (nogGeen && nogGeen.checked)) {
      const reden = !checkEl
        ? "veld niet meer gevonden"
        : nogGeen && nogGeen.checked
          ? 'staat nog op "nog geen opgave"'
          : `veld bevat nu "${checkEl.value}"`;
      throw new Error(`Niet opgeslagen — ${reden}`);
    }
    const checkDatum = checkForm.querySelector('input[name="datum_opgave"]');
    const eerdere = volkenStand.get(`${contactId}-${jaar}`) || {};
    volkenStand.set(`${contactId}-${jaar}`, {
      aantal: raw,
      datum: checkDatum ? checkDatum.value : "",
      multi: eerdere.multi || false,
    });
  }

  function makeVolkenControls(id, jaar) {
    const wrap = document.createElement("span");
    wrap.style.whiteSpace = "nowrap";

    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.step = "1";
    input.className = INP_CLASS;
    input.placeholder = "volken";
    input.title = `Aantal bijenvolken ${jaar} (huidige waarde verschijnt bij focus).\nEnter of ✓ = opslaan zoals de pagina 'Opgave bijenvolken' dat doet.`;

    const save = document.createElement("button");
    save.type = "button";
    save.className = SAVE_CLASS;
    save.textContent = "✓";
    save.title = `Bijenvolken ${jaar} opslaan`;

    input.addEventListener("focus", () => prefillVolken(input, id, jaar));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        doSave();
      }
    });
    volkenInputs.push({ input, contactId: id, jaar });

    async function doSave() {
      if ((input.value || "").trim() === "") return;
      save.disabled = true;
      input.classList.remove("konvib-ok", "konvib-err");
      const original = save.textContent;
      save.textContent = "…";
      try {
        await saveVolken(input, id, jaar);
        input.classList.add("konvib-ok");
        save.textContent = original;
        setTimeout(() => input.classList.remove("konvib-ok"), 2500);
      } catch (err) {
        input.classList.add("konvib-err");
        save.textContent = original;
        save.title = `Opslaan mislukt (contact ${id}, ${jaar}): ${err.message}`;
        console.error(`[Konvib] bijenvolken ${id}/${jaar} mislukt:`, err);
      } finally {
        save.disabled = false;
      }
    }
    save.addEventListener("click", doSave);

    wrap.append(input, save);
    return wrap;
  }

  function addButtonToRow(link, id) {
    const row = link.closest("tr") || link.closest("li");

    if (row) {
      if (row.querySelector(`.${BTN_CLASS}`)) return; // al voorzien
      const jaar = yearForRow(row);
      const container = document.createElement(jaar && row.tagName === "TR" ? "td" : "span");
      container.appendChild(makeButton(id));
      if (jaar) container.appendChild(makeVolkenControls(id, jaar));
      row.appendChild(container);
      return;
    }

    // Geen rij gevonden: knop direct achter de link hangen.
    if (link.nextElementSibling && link.nextElementSibling.classList.contains(BTN_CLASS)) return;
    link.after(makeButton(id));
  }

  // --------------------------------------------------------- FAVV: contactinfo
  // Naam, FAVV-nummer (indien al gekend) en postcode+gemeente van het contact.
  async function haalContactInfo(contactId) {
    const url = `${location.origin}/contacten/${contactId}/`;
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) throw new Error(`Contactpagina ophalen mislukt (HTTP ${res.status})`);
    const doc = new DOMParser().parseFromString(await res.text(), "text/html");

    const naamEl = doc.querySelector("main h1, h1");
    const naam = naamEl ? naamEl.textContent.replace(/\s+/g, " ").trim() : null;

    let favv = null;
    let gemeente = null;
    let postcode = null;
    for (const blok of doc.querySelectorAll("div.col-md-6.mb-3, div.col-md-3.mb-3")) {
      const labelEl = blok.querySelector(".text-muted.small");
      const label = labelEl ? labelEl.textContent.replace(/\s+/g, " ").trim() : null;
      if (label === "FAVV-nummer") {
        favv = blok.textContent.replace("FAVV-nummer", "").replace(/\s+/g, " ").trim();
      } else if (label === "Adres") {
        const regels = [...blok.querySelectorAll(":scope > div")].filter(
          (d) => !d.classList.contains("text-muted")
        );
        for (const r of regels) {
          const m = r.textContent.replace(/\s+/g, " ").trim().match(/^(\d{4})\s+(.+)$/);
          if (m) {
            postcode = m[1];
            gemeente = m[2];
            break;
          }
        }
      }
    }
    return { naam, favv: favv && favv !== "-" ? favv : null, gemeente, postcode };
  }

  // ------------------------------------------------------------- FAVV: zoeken
  // FAVV-nummer opslaan op de contactbewerker (/contacten/<id>/bewerken/):
  // GET formulier → alle velden + favv_nummer → POST (zelfde patroon als saveVolken).
  async function saveFavvNummer(contactId, nummer) {
    const editUrl = `${location.origin}/contacten/${contactId}/bewerken/`;
    const getRes = await fetch(editUrl, { credentials: "same-origin" });
    if (!getRes.ok) throw new Error(`Bewerkingspagina ophalen mislukt (HTTP ${getRes.status})`);
    const doc = new DOMParser().parseFromString(await getRes.text(), "text/html");
    const form = findContentForm(doc, 'input[name="favv_nummer"]');
    if (!form) throw new Error("Geen contactformulier gevonden op de bewerken-pagina");

    const data = formToParams(form);
    data.set("favv_nummer", nummer);
    const hasToken = !!form.querySelector('input[name="csrfmiddlewaretoken"]');

    const action = new URL(form.getAttribute("action") || editUrl, editUrl).href;
    const postRes = await fetch(action, {
      method: "POST",
      credentials: "same-origin",
      headers: postHeaders(hasToken),
      body: data.toString(),
      referrer: editUrl,
    });
    judgePost(postRes, await postRes.text(), (p) => p.includes("/bewerken/"));
  }

  function maakChip(displayText, title, copyText) {
    const chip = document.createElement("span");
    chip.className = FAVV_CHIP_CLASS;
    chip.textContent = displayText;
    chip.title = title;
    if (copyText) {
      chip.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(copyText);
          const oud = chip.textContent;
          chip.textContent = "gekopieerd ✓";
          setTimeout(() => (chip.textContent = oud), 1200);
        } catch {
          /* klembord niet beschikbaar */
        }
      });
    }
    return chip;
  }

  function toonResultaten(resSpan, rows, naam, gemeente, contactId) {
    resSpan.textContent = "";
    if (!rows.length) {
      const chip = maakChip(
        "geen match",
        `Geen FAVV-actor gevonden voor "${naam}".\nZoek handmatig op foodweb.be (Operator opzoeken)${gemeente ? ` — woonplaats lid: ${gemeente}` : ""}.`,
        null
      );
      chip.classList.add("leeg");
      resSpan.appendChild(chip);
      return;
    }
    const max = Math.min(rows.length, 5);
    for (let i = 0; i < max; i++) {
      const r = rows[i];
      const isLno = r.opNrRaw.startsWith("0");
      const label = `${isLno ? "LNO" : "OP"} ${r.opNr}` + (r.favvGemeente ? ` · ${r.favvGemeente}` : "");
      const uitleg = isLno
        ? "LNO-nummer (begint met 0) — het OP Uniek Nr staat er meestal naast"
        : "OP Uniek Nr (10 cijfers, zoals in de FAVV-lijst)";
      const uniek = rows.length === 1;
      const chip = maakChip(
        label,
        `${r.naam}${r.favvGemeente ? ` · FAVV-gemeente: ${r.favvGemeente}` : ""} · ${uitleg}${uniek ? " — unieke match" : ""} — klik = opslaan in KonVIB, alt+klik = kopiëren`,
        null
      );
      if (!uniek) chip.classList.add("meer");

      // Klik = OP-nummer van deze actor opslaan in het FAVV-nummer-veld van
      // het contact (ook als je op de LNO-chip klikt). Alt+klik = kopiëren.
      const opRaw =
        (r.linkedNummers && r.linkedNummers.find((n) => !n.startsWith("0"))) || r.opNrRaw;
      chip.addEventListener("click", async (e) => {
        if (chip.dataset.opgeslagen) return;
        if (e.altKey) {
          try {
            await navigator.clipboard.writeText(r.opNrRaw);
            const oud = chip.textContent;
            chip.textContent = "gekopieerd ✓";
            setTimeout(() => (chip.textContent = oud), 1200);
          } catch {
            /* klembord niet beschikbaar */
          }
          return;
        }
        const oud = chip.textContent;
        chip.textContent = "opslaan…";
        try {
          await saveFavvNummer(contactId, opRaw);
          chip.dataset.opgeslagen = "1";
          chip.classList.remove("meer");
          chip.textContent = oud + " ✓";
          chip.title = `${opRaw} opgeslagen als FAVV-nummer van contact ${contactId} in KonVIB`;
        } catch (err) {
          chip.textContent = oud;
          chip.classList.add("fout");
          chip.title = `Opslaan mislukt: ${err.message}`;
          console.error("[Konvib] FAVV-nummer opslaan mislukt:", err);
        }
      });
      resSpan.appendChild(chip);

      const link = document.createElement("a");
      link.href = `https://www.foodweb.be/operator/Public/ViewOperator.aspx?Id=${r.operatorId}`;
      link.target = "_blank";
      link.rel = "noopener";
      link.className = FAVV_LINK_CLASS;
      link.textContent = "↗";
      link.title = "Open deze operator in FoodWeb om te controleren";
      resSpan.appendChild(link);
    }
    if (rows.length > max) {
      const extra = maakChip(`+${rows.length - max} meer`, "Meer matches gevonden", null);
      extra.classList.add("leeg");
      resSpan.appendChild(extra);
    }
  }

  async function favvZoekVoorRij(btn, resSpan, contactId) {
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "…";
    resSpan.textContent = "";
    try {
      const info = await haalContactInfo(contactId);

      if (info.favv) {
        // KonVIB heeft al een FAVV-nummer → tonen, niet zoeken.
        const chip = maakChip(
          info.favv,
          `${info.favv} staat al in KonVIB — klik = kopieer`,
          info.favv.replace(/\./g, "")
        );
        resSpan.appendChild(chip);
        return;
      }
      if (!info.naam) throw new Error("Naam niet gevonden op de contactpagina");

      if (typeof chrome === "undefined" || !(chrome.runtime && chrome.runtime.sendMessage)) {
        throw new Error(
          "Werkt alleen met de geïnstalleerde extensie: FoodWeb staat geen rechtstreekse opvraag vanuit de pagina toe (CORS)."
        );
      }

      const antw = await chrome.runtime.sendMessage({
        type: "favvZoek",
        naam: info.naam,
        gemeente: info.gemeente,
      });
      if (!antw || !antw.ok) throw new Error((antw && antw.fout) || "Onbekende fout in de zoekdienst");
      toonResultaten(resSpan, antw.rows, info.naam, info.gemeente, contactId);
    } catch (err) {
      resSpan.textContent = "";
      const boodschap = String(err.message || err);
      const kort =
        /failed to fetch|networkerror|enotfound|servfail/i.test(boodschap)
          ? "FoodWeb onbereikbaar"
          : boodschap.length > 45
            ? boodschap.slice(0, 45) + "…"
            : boodschap;
      const chip = maakChip("fout · " + kort, boodschap, null);
      chip.classList.add("leeg");
      resSpan.appendChild(chip);
      console.error("[Konvib] FAVV-zoek mislukt:", err);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  }

  function makeFavvButton(contactId) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = FAVV_BTN_CLASS;
    btn.textContent = "FAVV";
    btn.title = `Zoek het OP Uniek Nr van deze imker in FAVV FoodWeb (op naam + gemeente).\nResultaten verschijnen hiernaast: klik = FAVV-nummer direct opslaan in KonVIB, alt+klik = kopiëren, ↗ = FoodWeb-pagina.`;
    const resSpan = document.createElement("span");
    resSpan.className = FAVV_RES_CLASS;
    btn.addEventListener("click", () => favvZoekVoorRij(btn, resSpan, contactId));
    return { btn, resSpan };
  }

  function addButtonToName(link, id) {
    if (
      link.nextElementSibling &&
      link.nextElementSibling.classList &&
      link.nextElementSibling.classList.contains(FAVV_WRAP_CLASS)
    ) {
      return; // al voorzien
    }
    const wrap = document.createElement("span");
    wrap.className = FAVV_WRAP_CLASS;
    wrap.style.whiteSpace = "nowrap";
    const { btn, resSpan } = makeFavvButton(id);
    wrap.append(btn, resSpan);
    link.after(wrap);
  }

  function addButtons() {
    injectStyle();
    const links = document.querySelectorAll('a[href*="/contacten/"]');
    for (const link of links) {
      const id = contactIdFromHref(link.getAttribute("href"));
      if (!id) continue;
      addButtonToRow(link, id);   // + lidmaatschap en volken, in de rij
      addButtonToName(link, id);  // FAVV-zoek, achter de naam
    }
    vulVolkenInputs(); // nieuwe veldjes meten laden overzichtsdata vullen
  }

  // ------------------------------------------------------------- POST: lidmaatschap
  // 1) nieuw-URL opzoeken via de contactpagina
  // 2) formulier uitlezen (GET) met csrfmiddlewaretoken en standaardwaarden
  // 3) POST versturen — dit is de actie die het lidmaatschap aanmaakt
  async function submitNieuwForm(contactId) {
    const nieuwUrl = await resolveNieuwUrl(contactId);

    const getRes = await fetch(nieuwUrl, { credentials: "same-origin" });
    if (!getRes.ok) throw new Error(`Formulierpagina ophalen mislukt (HTTP ${getRes.status})`);
    const html = await getRes.text();

    const doc = new DOMParser().parseFromString(html, "text/html");
    const form = findContentForm(doc, 'select[name="type_lidmaatschap"]');
    if (!form) throw new Error("Geen lidmaatschapformulier gevonden op de nieuw-pagina");

    const data = formToParams(form);
    const hasToken = !!form.querySelector('input[name="csrfmiddlewaretoken"]');

    const action = new URL(form.getAttribute("action") || nieuwUrl, nieuwUrl).href;
    const postRes = await fetch(action, {
      method: "POST",
      credentials: "same-origin",
      headers: postHeaders(hasToken),
      body: data.toString(),
      referrer: nieuwUrl,
    });
    judgePost(postRes, await postRes.text(), (p) => p.endsWith("/nieuw/"));
  }

  async function handleClick(btn, contactId) {
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "bezig…";
    btn.classList.remove("konvib-nlw-ok", "konvib-nlw-err");

    try {
      await submitNieuwForm(contactId);
      btn.textContent = "✓ aangemaakt";
      btn.classList.add("konvib-nlw-ok");
      setTimeout(() => location.reload(), 700); // lijst verversen
    } catch (err) {
      btn.disabled = false;
      btn.textContent = original;
      btn.classList.add("konvib-nlw-err");
      btn.title = `Mislukt (contact ${contactId}): ${err.message}\n\nOpen de contactpagina handmatig en klik daar op 'Nieuw lidmaatschap'.`;
      console.error(`[Konvib] nieuw lidmaatschap contact ${contactId} mislukt:`, err);
    }
  }

  // -------------------------------------------------------------- opstart
  addButtons();

  // Werkjaaroverzichten laden (één request per jaar) zodat alle volken-velden
  // meteen de geregistreerde aantallen tonen.
  (async () => {
    const jaren = [
      ...new Set(
        [...document.querySelectorAll("h2")]
          .map((h) => parseInt(h.textContent, 10))
          .filter((n) => !isNaN(n))
      ),
    ];
    for (const jaar of jaren.sort((a, b) => b - a)) {
      await laadVolkenOverzicht(jaar);
      vulVolkenInputs();
    }
  })();

  // Als de pagina de lijst later (opnieuw) rendert, knoppen opnieuw plaatsen.
  let timer = null;
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(addButtons, 300);
  });
  observer.observe(document.body, { childList: true, subtree: true });
})();

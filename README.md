# Konvib – lidmaatschap, bijenvolken & FAVV-zoek (Chrome-extensie)

## Wat het doet

Op `https://leden.konvib.be/lidmaatschappen/` krijgt elke lidrij drie tools:

1. **“+ lidmaatschap”** (groen) — maakt met één klik een nieuw lidmaatschap aan met de standaardwaarden van het nieuw-formulier (nieuwste werkjaar + Hoofdlid).
2. **“volken”-veld + ✓** — het aantal bijenvolken van het werkjaar van de rij; Enter of ✓ slaat op zoals de pagina “Opgave bijenvolken” dat doet. De geregistreerde aantallen staan meteen in de velden.
3. **“FAVV”** (blauw, achter de naam) — zoekt het **OP Uniek Nr** van de imker via FAVV FoodWeb; klik op een resultaat slaat het op als FAVV-nummer van het contact, alt+klik kopieert het alleen.

Elke klik op “+ lidmaatschap” is een echte aanmaking (€ 35); elke ✓ bij volken is een echte opgave.

## Installatie

1. Open `chrome://extensions` en zet **Ontwikkelaarsmodus** aan.
2. Klik **Uitgepakte extensie laden** en kies de map `konvib-lidmaatschap-knop`.
3. Ververs de ledenlijst (F5) als die al open stond.

Je moet ingelogd zijn op leden.konvib.be; de extensie gebruikt je sessie.

---

## Hoe het werkt

### “+ lidmaatschap”

- Doet exact dezelfde POST als die van `/leden/<ledenid>/lidmaatschappen/nieuw/`, met de standaardwaarden van dat formulier (nieuwste werkjaar + Hoofdlid).
- Alt+klik = de nieuw-pagina gewoon openen om zelf te kiezen.

### “volken”-veld

- Slaat op zoals de pagina `/contacten/<contactid>/bijenvolken/<jaar>/bewerken/` dat doet.
- De geregistreerde aantallen staan meteen in de velden (één ophaal per werkjaar via `/bijenvolken/?jaar=…`).
- Opslaan wordt **geverifieerd**: na de POST wordt het formulier opnieuw gelezen en pas als het aantal er echt staat (én het vinkje “nog geen opgave” uit staat) krijg je een ✓ — zo kan een opslag niet meer stilletjes mislopen.
- Bij leden met meerdere standen wordt niet blind ingevuld (placeholder “totaal N”; het veld schrijft stand 1).

### FAVV-zoek (getest)

- Klik → de contactpagina van het lid wordt gelezen: naam (h1), postcode+gemeente (uit het adresblok) en het bestaande **FAVV-nummer**. Staat dat nummer er al in, dan wordt het gewoon getoond zonder zoekactie.
- Anders zoekt de **background service worker** op `foodweb.be/operator/Public/SearchOperator.aspx`:
  1. GET de zoekpagina (ASP.NET: `__VIEWSTATE`/`__EVENTVALIDATION` uitlezen);
  2. POST met `Denomination` = de naam, eerst omgedraaid (“De Bock Joost”), dan zoals KonVIB ze toont (“Joost De Bock”) — max. 2 verzoeken;
  3. resultaattabel parsen → nummer + naam, beste match bovenaan (exacte naammatch wint);
  4. per topkandidaat (max. 5) de **operatorpagina** ophalen: die toont in de Koppeling(en)-tabel de **FAVV-gemeente** van de registratie (bijv. “Eke”) én alle gelinkte nummers — getoond in de chip en gebruikt om kandidaten met een overeenkomende woonplaats naar boven te sorteren (nooit als filter: FAVV-gemeente kan afwijken van de woonplaats in KonVIB).
- **Klik op een resultaat = opslaan in KonVIB**: de knop schrijft het **OP-nummer** (altijd het nummer zónder voorloop-0, ook als je op de LNO-chip klikt) als `favv_nummer` in `/contacten/<id>/bewerken/` — via GET formulier + CSRF-token + POST met alle overige velden ongewijzigd (zelfde patroon als de volken-opslag). De chip wordt dan “✓ opgeslagen”. Alt+klik kopieert het nummer alleen. Staat er al een FAVV-nummer in KonVIB, dan toont de knop dat zonder te zoeken (klik = kopiëren).
- **Bewust geen gemeentefilter** op de zoekopdracht zelf: het adres van particulieren is “Privé” en wordt door FoodWeb niet meegefilterd — met het filter verdwijnen juist de echte leden uit de resultaten (getest). 
- Nummerlabels: begint met **0** = LNO-nummer; **9** (personen) of **2** (bedrijven) = **OP Uniek Nr**, het nummer uit de FAVV-lijst. Bij twijfel: ↗ opent de operatorpagina.
- FoodWeb doet dit via de service worker omdat foodweb.be geen CORS-headers stuurt; rechtstreeks vanuit de pagina is het geblokkeerd (in een los geïnjecteerd script verschijnt daarom een duidelijke foutmelding).

## Beperkingen

- **PAP-filter “Imker - houden bijen” (PAP Id 684) kan niet via FoodWeb’s publieke zoekfunctie**: het zoekformulier heeft geen activiteitsfilter, de resultaattabel bevat geen activiteitenkolom en de operatorpagina toont voor particulieren geen activiteiten (alleen “Geen enkele erkenning/toelating”). De enige openbare bron met PAP Id 684 is de CSV (`static.favv.be/bo-documents/inter_actieve_actoren_NL.csv`, 84 MB, ~11 400 imker-rijen) — maar die bevat **geen namen**, dus op naam zoeken kan alleen via FoodWeb. (Mogelijke uitbreiding: de CSV één keer in de worker downloaden en cachen, en een gevonden nummer daartegen verifiëren.)
- De volken-opslag en de lidmaatschapsknop gebruiken de standaardwaarden; afwijkende keuzes (ander lidtype/werkjaar, meerdere bijenstanden) doen met Alt-klik / de volledige pagina.

## Bestanden

- `manifest.json` — MV3; content script op `https://leden.konvib.be/lidmaatschappen*`; background worker met host-toestemming voor `https://www.foodweb.be/*`.
- `content.js` — knoppen/velden in de lijst; leest KonVIB-pagina’s (zelfde sessie).
- `background.js` — FoodWeb-zoekdienst (GET formulier → POST zoekopdracht → resultaten).

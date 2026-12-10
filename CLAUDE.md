# Stroški

## Kaj
Osebna aplikacija (PWA, vanilla JS) za stroške, premoženje in ure (RTC). Zavihek Nakupi povezuje slikane račune, akcije trgovin, zalogo, nakupovalni seznam in zgodovino cen. Celotna aplikacija je samo zame; ločena aplikacija **Nakupi** (`nakupi/`, samo Shramba, Akcije, Seznam, računi) je tudi za punco.

## Status
- Končano (17. 11. 2026): scraper akcij (Tuš, Lidl, Hofer, Mercator, Eurospin), zgodovina cen na veji `cene`, Shramba, Seznam (optimizacija po trgovinah), simulacija 12 mesecev v Premoženju.
- Branje računov (1. 12. 2026): bralnik je PaddleOCR na napravi (`js/paddle.js` brez DOM, `js/ocr.js` nalaganje), brezplačno in brez oblaka; modeli (~27 MB, jsDelivr `@gutenye/ocr-models`, preverjeni po SHA-256) v predpomnilniku `ocr-paddle-v1`, ki ga `sw.js` ne briše. Tesseract je samo rezerva, če se Paddle ne naloži. Razčlenjevanje stolpcev (`explainLine`: količina × cena − popust = znesek) v `js/receipt.js`, testi v `test/receipt.test.mjs` (izmišljeni računi). Pravi računi za lokalni preizkus: `_racuni/` (v `.gitignore`), izvirniki v `OneDrive\[01] Osebno\[01] Finance\Računi trgovine`. Uporabnik ne želi plačljivih API-jev (tudi ne Claude API). Uporabnik potrdil (1. 12.), da račun Interspar v aplikaciji deluje.
- Naslednji korak: preizkus na telefonu (čas branja, ali se prikaže opozorilo o rezervnem bralniku, pomnilnik); več računov drugih trgovin (Lidl, Hofer, Tuš) za teste.
- Nakupi za punco (17. 11. 2026): ločeni podatki, vsak ima svoj račun in svoj trezor. Pozneje morda skupno gospodinjstvo: skupna Shramba in Seznam (nastavitvi `pantry`, `shoplist` in računi) v ločenem skupnem šifriranem prostoru s svojim geslom, ne v osebnem trezorju.
- Statistika (17. 11. 2026, razširjeno 27. 11.): Pregled → Statistika (`js/statistics.js`, `js/views/statistics.js`): prihranki, tempo in napoved konca meseca, dnevi v tednu in dnevi brez porabe, kategorije, fiksno/spremenljivo, velikost nakupov, prejemniki, največji izdatki, »Kaj kupuješ« (1. 12., `shopBasket`: postavke s slikanih računov po skupinah izdelkov, največ denarja, najpogosteje, spremembe redne cene pred popustom). Ponavljajoče = `seriesId`.
- Knjižnica izdelkov (17. 11. 2026): Nakupi → Izdelki (`js/catalog.js`, `js/views/catalog.js`). Isti izdelek z različnimi imeni po trgovinah prepozna samodejno (`variantOf`: brez iskalnih, splošnih besed in velikosti ostane različica, npr. »bel«; seznama `GENERIC` in `SYN` dopolnjuj ob napakah), ročni ✓/✗ ostane za popravke. Pokaže, kje je zdaj najceneje, preračunano na isto velikost. Zgodovina iz `index.json` na veji `cene` (piše ga `scraper/history.mjs`). Namen: nabava sladkarij za hladilnik v službi.
- Računi v PDF (23. 11. 2026): `js/pdf.js` prebere besedilo digitalnega PDF-ja naravnost, skeniran PDF pa nariše in pošlje v OCR; isti modul uporablja Hoferjev letak.
- Moji izdelki (23. 11. 2026): prva stran Izdelkov razvrsti po nasvetu (`verdict`: kupi zdaj, počakaj, v akciji a predrago, ni v akciji), cena na kos (`withPieceSize`), meja `target` in prodajna cena `sell`. Naslednje: nakup po trgovinah, »Zate« iz Akcij v Moje izdelke. Odprto: slikanje računa na telefonu odpove (vzrok še ni znan; na računalniku deluje).
- Obvestila o akcijah (18. 11. 2026): izdelek z zvoncem 🔔 (Izdelki) se shrani v Supabase `deal_alerts` (samo podatki za prepoznavanje), naprava v `push_subscriptions` (`supabase/deal-alerts.sql`). Dnevni workflow pošlje Web Push (`scraper/alerts.mjs`, `scraper/webpush.mjs`, brez knjižnic) prek `push_jobs`/`push_done` s ključem `PUSH_SECRET` (v bazi samo odtis). Skrivnosti GitHub: `PUSH_SECRET`, `VAPID_PRIVATE_KEY`; javni ključ v `js/config.js`. Ročni preizkus: workflow »Preizkus obvestil«. Dnevniki workflowa so javni: izpisuj samo števila.
- Cene delnic (17. 11. 2026): delnice in skladi z oznako (ticker) dobijo ceno enkrat na dan prek Supabase funkcije `stock_chart` (`supabase/stock-quotes.sql`, Yahoo Finance; uporabnik jo mora zagnati v SQL Editorju). Oznake ne gredo v javni repozitorij. Volatilnost za simulacijo se izmeri iz zadnjega leta cen; pričakovani donos ostane predpostavka.
- Hladilnik RTC (10. 12. 2026): Nakupi → RTC (`js/rtc.js`, `js/views/rtc.js`): zaloga po FIFO, predlog cene na izdelek (povprečna nabavna vrednost zaloge, navzgor na 0,10 €), zaslužek; na računu 🧊 pri postavki. Večerno opravilo Claude v oblaku (21:00 UTC, `scraper/razvrscanje.md`) poveže imena z računov z izdelki (`items[key].p`, kosi `k`); aplikacija pošlje izdelke v `shop_catalog` (`supabase/shop-types.sql`, uporabnik mora SQL zagnati znova). Prednost: 🧊 > ročni kosi > ročni ✓/✗ > Claude > pravila imena.
- Odprto: Spar ni vključen (API rabi ključ iz njihove kode, tega ne obidemo); možnost je javni PDF »Znižani favoriti«.
- Cikli akcij se pokažejo šele, ko je izdelek vsaj dvakrat v akciji (od ~decembra 2026).

## Orodja
Node (brez odvisnosti, brez builda), ES moduli v brskalniku, Supabase (šifrirana sinhronizacija nastavitev), GitHub Actions, GitHub Pages.

## Kako poženem
- Razvoj: `node dev-server.mjs` → http://localhost:5173 (Nakupi: http://localhost:5173/nakupi/)
- Testi: `node --test` (morajo iti skozi pred vsakim commitom; poganja jih tudi workflow)
- Scraper lokalno: `node scraper/deals.mjs`, zgodovina: `node scraper/history.mjs <mapa> <deals.json> [datum]`

## Poti
- GitHub: `jakobboro-wq/stroski` (**javen**, ker ga streže GitHub Pages: https://jakobboro-wq.github.io/stroski/, Nakupi: https://jakobboro-wq.github.io/stroski/nakupi/)
- Veje: `main` (koda), `akcije` (dnevni `deals.json`, force push), `cene` (zgodovina cen, nikoli ne prepisuj)
- Workflow: `.github/workflows/akcije.yml`, dnevno (dejansko okoli 11:30–12:45 UTC)
- Osebni podatki: samo v brskalniku in v Supabase (šifrirano), nikoli v repozitoriju

## Konvencije
- Repo je javen: osebni podatki (`*.json`, `*.xlsx`, `*.csv`, …) so v `.gitignore`. Testi uporabljajo samo izmišljene podatke, fiksture so sintetične (ne kopije strani trgovin).
- Ob spremembi datotek aplikacije dvigni `CACHE` v `sw.js` in dodaj nove datoteke v seznam `SHELL`.
- Nakupi (`nakupi/index.html`, `js/nakupi.js`, `js/views/shop-settings.js`) uvažajo iste module kot Stroški. Pogledi Nakupov ne smejo uvažati ničesar, kar rabi elemente samo iz glavnega `index.html` (npr. `dialog.js`, `txDialog`).
- Logika brez DOM v `js/*.js` (testirana), prikaz v `js/views/*.js`. Nastavitve, ki naj se sinhronizirajo: `getSetting`/`saveSetting`; `localStorage` samo za stanje UI na napravi.
- Scraper: samo javne strani ali endpointi, ki jih stran sama kliče brez prijave. Zaščit (API ključi, zavrnjeni dostopi) ne obidemo.
- Trgovina, ki pri scrapanju ne uspe ali vrne < 30 % prejšnjega števila, obdrži včerajšnje akcije (`stale: true`). Izjema ob nedeljah: Lidl takrat na naslovni pokaže samo akcije naslednjega tedna, zato padec ni napaka; današnjim se dodajo včerajšnje, ki še veljajo (`kept`).
- Besedila v aplikaciji in komentarji v slovenščini. Denar v EUR, cene na enoto na kg ali l.
- Git identiteta je nastavljena lokalno v repozitoriju.

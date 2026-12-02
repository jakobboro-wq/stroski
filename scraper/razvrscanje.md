# Sobotno razvrščanje izdelkov (navodila za Claude v oblaku)

Cilj: vsako ime izdelka z računa (npr. `PISC.FILE 500G` iz Mercatorja, `Piščančji file, 500 g` iz Hoferja)
pripiši **vrsti izdelka** (npr. `piscancji-file`), da aplikacija primerja ceno na kg, l ali kos med trgovinami
in s trenutnimi akcijami. Cene in primerjavo izračuna aplikacija sama; ti samo razvrščaš.

## Postopek

1. `node scraper/razvrsti.mjs prenesi` → `/tmp/razvrsti/jobs.json`: `[{ user_id, items: [{ key, name, g }], data }]`.
   `data` je dosedanja razvrstitev (ali `null` ob prvem zagonu).
2. Za vsakega uporabnika zapiši **samo spremembo** v `/tmp/razvrsti/out.json`:
   `[{ "user_id": "...", "types": {nove ali popravljene vrste}, "items": {novi ali prestavljeni izdelki}, "note": "..." }]`.
   Skripta jo združi z dosedanjo `data`. Sama odstrani samo izdelke, ki jih aplikacija ni več poslala (npr. račun iz
   restavracije), in vrste brez izdelkov. Aplikacija pošilja samo račune iz trgovin z živili. Novi izdelki = `items` iz `jobs.json`, katerih `key` še ni v `data.items`.
3. `node scraper/razvrsti.mjs akcije /tmp/razvrsti/out.json` izpiše, katere današnje akcije ujamejo besede vsake vrste iz `out.json`
   (da preveriš obstoječo vrsto, jo kopiraj v `out.json`).
   Popravi `terms`/`not`, dokler ne ujamejo pravih izdelkov (in ne napačnih, npr. piščančje hrenovke pri filejih).
4. `node scraper/razvrsti.mjs shrani /tmp/razvrsti/out.json`. Če izpiše napake, jih popravi in ponovi.

## Oblika (`data`, kot jo hrani baza; v `out.json` pošlješ samo spremenjene dele)

```json
{
  "types": {
    "piscancji-file": { "name": "Piščančji file", "g": "meso", "basis": "kg",
                        "terms": ["piscancji file", "pisc file", "piscancje prsi"], "not": ["hrenovk", "pariz", "narezek"] }
  },
  "items": {
    "pisc file": { "t": "piscancji-file" },
    "jajca": { "t": "jajca", "q": 10, "u": "kos" },
    "vrecka": { "t": null }
  },
  "note": "Kratek povzetek tedna v slovenščini (1–3 stavki)."
}
```

- **Vrsta** (`types`): id iz malih črk brez šumnikov in vezajev (`mleko-polnomastno`). `name` slovensko s šumniki.
  `g` je ena od skupin aplikacije: sadje, meso, mlecni, kruh, shramba, zajtrk, sladko, zamrznjeno, pripravljeno,
  pijace, alkohol, drogerija, zivali, drugo. `basis`: `kg` (meso, sir, sadje, moka …), `l` (mleko, sok, olje …)
  ali `kos` (jajca, kruh v kosih, toaletni papir v rolah …).
- **`terms`**: iskalne besede za akcije, male črke brez šumnikov. Ime ustreza, če vsebuje VSE besede vsaj enega
  izraza (beseda se ujema tudi kot začetek: `pisc` ujame `piscancji`). `not`: izrazi, ki ime izločijo.
- **Izdelki** (`items`): ključ je `key` iz `jobs.json` (ne `name`). `t` je id vrste ali `null` (vrečka, kavcija,
  povratna embalaža, darilna kartica, neprepoznavno). `q`/`u` samo, če velikosti ni v imenu ali je napačna
  (npr. `JAJCA M 10/1` → `q: 10, u: "kos"`; `MLEKO 1/1` → `q: 1, u: "l"`).

## Pravila razvrščanja

- **Isti izdelek, različne trgovine → ista vrsta.** Mercator `PISC.FILE`, Spar `PIŠČ. PRSNI FILE`, Hofer
  `Piščančji file` so vsi `piscancji-file`. Okrajšave na računih so pogoste (`COK.` = čokolada, `PISC.` = piščanec,
  `MLEC.` = mlečni, `S.` = sir, `JOG.` = jogurt).
- **Vrsta naj bo tako ozka, da je primerjava cene smiselna**, in tako široka, da združi trgovine:
  piščančji file ≠ cel piščanec ≠ piščančja bedra; mleko 3,5 % in 1,5 % lahko skupaj (`mleko`), trajno in sveže
  tudi; jogurt navadni ≠ sadni; sir gauda ≠ mozzarella. Blagovna znamka NI razlog za ločeno vrsto.
- **Obstoječih id-jev ne preimenuj in ne briši** (aplikacija si jih morda zapomni). Nove vrste dodajaj, obstoječe
  dopolnjuj (`terms`, `not`). Napačno razvrščen izdelek prestavi.
- Po združitvi mora biti vsak `key` iz `jobs.json` v `items` (sicer `shrani` javi napako). Starih ni treba ponavljati.
- `note`: kaj je novega ta teden (npr. »Dodanih 12 izdelkov, 3 nove vrste: …«). Brez cen (jih ne vidiš).

## Prepovedano

- Ne commitaj in ne pushaj ničesar. Repozitorij je javen; imena izdelkov in `jobs.json` ne smejo vanj.
- Ne izpisuj `user_id` v povzetku. Ne kliči drugih naslovov kot Supabase projekta in surovih datotek GitHub.

# Dwaalspoor 🥾

**Een gratis, open-source wandelapp.** Je kunt er routes in zoeken, zelf routes plannen, ze volgen met GPS en je wandelingen opnemen. Er is ook een Apple Watch-app met een complicatie voor op je wijzerplaat.
Geen account, geen advertenties, geen abonnement. Al je gegevens blijven op je eigen toestel.

Kaarten en routes komen van [OpenStreetMap](https://www.openstreetmap.org), de "Wikipedia van kaarten". Iedereen kan routes toevoegen via deze repository.

---

## Wat kan de app?

| Functie | Dwaalspoor | Vergelijkbaar met |
|---|---|---|
| Routes in de buurt zoeken (OSM-wandelroutes + gemeenschapsroutes) | ✅ gratis | AllTrails, Wikiloc |
| Zoeken op routenaam (bv. "GR 5", "Muziekbos") in de databank van Waymarked Trails / OpenStreetMap | ✅ | AllTrails |
| GPX van wandelknooppunt.be, routen.be, ANWB… openen en meteen starten | ✅ | Komoot (betalend per regio) |
| Filteren op afstand, lussen, gemeenschap | ✅ | AllTrails |
| Routedetail met afstand, stijgen, geschatte tijd, hoogteprofiel | ✅ | Komoot |
| Route volgen met GPS, km te gaan, aankomsttijd, voortgangsbalk | ✅ gratis | AllTrails+ (betalend) |
| Waarschuwing als je van de route afwijkt (geluid + gesproken) | ✅ gratis | AllTrails+ (betalend) |
| Navigeren naar het startpunt, route omdraaien | ✅ | Gaia GPS |
| Zelf plannen langs wandelpaden (tikken op de kaart) | ✅ | Komoot |
| **Automatisch een route laten maken**: lus of naar een bestemming, aantal km, verhard/onverhard/gemengd, mooiste of snelste, met varianten | ✅ gratis | Komoot (rondritten), Footpath |
| Gekleurde routes op de kaart aantikken om ze te openen en te starten | ✅ | Waymarked Trails |
| **Wandelknooppunten** (Vlaanderen/Nederland) tonen en aanklikken | ✅ | Wandelknooppunt.be |
| Wandeling opnemen, statistieken per jaar | ✅ | Strava |
| GPX importeren / exporteren / delen | ✅ | alle |
| Kaartlagen: standaard, topografisch (hoogtelijnen), luchtfoto, routes-overlay | ✅ | Gaia GPS |
| Offline: app werkt zonder netwerk, bekeken kaartstukken blijven bewaard | ✅ deels | OsmAnd, Organic Maps |
| Herstelt een onderbroken wandeling na herladen | ✅ | |
| Apple Watch: routes in de buurt, volgen, trilt bij afwijken, hartslag, bewaart in Gezondheid | ✅ | AllTrails+, WorkOutDoors |
| Complicatie op de wijzerplaat: km te gaan / laatste wandeling | ✅ | |
| Routes toevoegen voor iedereen | ✅ via GitHub | Wikiloc |

## Installeren op je iPhone (geen App Store nodig)

De iPhone-app is een **webapp (PWA)**. Je zet ze op je beginscherm en ze werkt dan als een gewone app.

1. Zet de app online (zie hieronder, ±5 minuten, gratis).
2. Open de link in **Safari** op je iPhone.
3. Tik op **Deel** (vierkant met pijltje) › **Zet op beginscherm**.
4. Open Dwaalspoor vanaf je beginscherm en sta **locatie** toe.

> **Belangrijk:** houd tijdens het wandelen het scherm aan (de app probeert dat zelf te doen). iOS pauzeert de GPS van webapps als het scherm vergrendeld is. Wil je met het scherm uit wandelen? Gebruik dan de Apple Watch-app. Die blijft wel volgen.

## Gratis online zetten met GitHub Pages

1. Maak een gratis account op [github.com](https://github.com).
2. Maak een nieuwe **public** repository met de naam `wandelvrij`.
3. Upload alle bestanden van deze map (of `git push`, zie onderaan).
4. Ga naar **Settings › Pages** en kies bij *Source*: **GitHub Actions**.
5. De meegeleverde workflow (`.github/workflows/routes.yml`) publiceert de app. Na ±1 minuut staat ze op
   `https://JOUW-GEBRUIKERSNAAM.github.io/wandelvrij/`
6. Vul in `js/config.js` bij `githubRepo` je eigen `gebruikersnaam/wandelvrij` in. Dan werkt de knop "Voeg toe aan gemeenschap".

```bash
cd wandelvrij
git remote add origin https://github.com/JOUW-GEBRUIKERSNAAM/wandelvrij.git
git push -u origin main
```

Lokaal testen op je computer: `python3 -m http.server 8000` en open `http://localhost:8000`.

## Automatisch een route laten maken

Ga naar **Plan › Automatisch**:
- **Lus** of **Naar een bestemming**. Start op je locatie, een plaats die je typt, of een punt op de kaart.
- **Afstand** van 2 tot 40 km. Bij een bestemming kun je een omweg vragen om aan je aantal km te komen.
- **Ondergrond**: maakt niet uit, onverhard, gemengd of verhard.
- **Voorkeur**: *mooiste* (veel paden, weinig drukke wegen, zo weinig mogelijk heen-en-terug) of *snelste* (zo kort en direct mogelijk).

De app legt tussenpunten rond je start, laat [BRouter](https://brouter.de) er een wandelroute langs paden door berekenen en past de lengte aan tot ze klopt. Dan beoordeelt hij elke variant op de ondergrond en het type pad uit OpenStreetMap. Je krijgt 4 varianten met een balk voor verhard en onverhard. Tik op *Andere varianten* voor nieuwe voorstellen.

## GPX-bestanden van andere sites gebruiken (wandelknooppunt.be, routen.be, ANWB…)

1. Maak of kies je route op de website en tik op **GPX downloaden** in Safari. Het bestand komt in *Bestanden › Downloads*.
2. Open Dwaalspoor › **Ontdek** › **GPX-bestand openen** › kies het bestand.
3. De route opent meteen. Tik op **Start route**. Ze blijft ook bewaard in *Mijn routes*.

Deel zulke bestanden niet in de gemeenschapsmap, tenzij de maker daar toestemming voor geeft.

## Routes toevoegen (voor iedereen)

Elke gemeenschapsroute is gewoon een GPX-bestand in de map [`routes/`](routes/).

- **In de app:** open een route of wandeling › *Voeg toe aan gemeenschap* › GPX bewaren › uploaden op GitHub.
- **Op GitHub:** *Add file › Upload files* in de map `routes/` en open een pull request.

Na goedkeuring maakt een GitHub Action automatisch `routes/index.json` opnieuw aan. Daarna verschijnt de route bij iedereen onder **Ontdek › Gemeenschap** en ook op de Apple Watch. Meer info in [CONTRIBUTING.md](CONTRIBUTING.md).

Je kunt ook rechtstreeks in **OpenStreetMap** wandelroutes toevoegen of verbeteren. Dan komen ze vanzelf in Dwaalspoor én in alle andere OSM-apps.

## Apple Watch-app

Zie [`watch/README.md`](watch/README.md). Bij elke wijziging bouwt GitHub de Watch-app gratis op een Mac in de cloud
(`.github/workflows/watch.yml`). Zo weet je zonder eigen Mac of de code werkt. Om hem op je horloge te zetten heb je wél
een Mac met Xcode nodig, of een Apple Developer-account om hem via TestFlight te verspreiden.

## Hoe zit het in elkaar?

```
index.html            app-scherm
css/app.css           stijl (licht en donker)
js/config.js          instellingen (repo, kaarten, snelheid…)
js/app.js             kaart, ontdekken, plannen, volgen, opnemen
js/services.js        OpenStreetMap (Overpass), BRouter, Open-Meteo, Nominatim
js/geo.js             afstand, hoogte, snappen aan de route
js/gpx.js             GPX lezen/schrijven
js/store.js           opslag op het toestel (IndexedDB)
sw.js                 offline werking + kaartcache
routes/               gemeenschapsroutes (GPX) + index.json
scripts/build-index.mjs   bouwt routes/index.json
watch/                Apple Watch-app + complicatie (SwiftUI, WidgetKit, HealthKit)
```

Geen build-stap, geen frameworks: gewone HTML/CSS/JavaScript plus [Leaflet](https://leafletjs.com). Zo kan iedereen meehelpen.

### Gebruikte gratis diensten

| Dienst | Waarvoor | Voorwaarden |
|---|---|---|
| OpenStreetMap-tegels | basiskaart | [tile usage policy](https://operations.osmfoundation.org/policies/tiles/) – niet massaal downloaden |
| OpenTopoMap | topografische kaart | CC-BY-SA |
| Waymarked Trails | wandelroutes-laag | gratis, met bronvermelding |
| Overpass API | routes en knooppunten zoeken | gratis, fair use |
| BRouter (brouter.de) | route plannen langs paden | gratis, fair use |
| Open-Meteo | hoogtedata | gratis, niet-commercieel |
| Nominatim | plaatsen zoeken | max. 1 zoekopdracht/seconde |

Groeit de app naar duizenden gebruikers? Dan kun je best eigen servers of een betaalde tegeldienst gebruiken, of een sponsor zoeken. Dat staat ingesteld in `js/config.js`.

## Ideeën voor later

- Reviews, foto's en "padconditie"-meldingen per route (heeft een kleine server nodig, bv. Supabase of PocketBase)
- Een kaartgebied downloaden voor volledig offline gebruik (vectortegels / PMTiles)
- Een native iPhone-app die met de Watch synchroniseert en op de achtergrond kan volgen
- Vertalingen (Frans, Engels, Duits)

## Licentie

Code: [MIT](LICENSE) – vrij te gebruiken, aan te passen en te delen.
Gemeenschapsroutes in `routes/`: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.nl).
Kaartdata: © OpenStreetMap-bijdragers (ODbL).

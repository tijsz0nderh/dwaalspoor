# Wandelvrij voor Apple Watch

Een zelfstandige Watch-app (je hebt geen iPhone-app nodig) met een complicatie voor op je wijzerplaat.

**Wat hij doet**
- Toont wandelroutes in de buurt: gemeenschapsroutes en OpenStreetMap-routes binnen 6 km.
- Je kunt een route volgen op de kaart. Je ziet km te gaan, km gewandeld, tijd en hartslag.
- Het horloge **trilt** als je van de route afwijkt, en nog eens als je er terug op zit.
- Hij blijft volgen met het scherm uit, want de wandeling loopt als *wandeltraining* in HealthKit.
- Je wandeling (met kaartspoor) wordt bewaard in de apps Gezondheid en Fitness.
- **Complicatie** (rond, rechthoekig, hoek, inline): km te gaan met een voortgangsring, of je laatste wandeling.

## Wat heb je nodig?

- Een **Mac** met **Xcode 15** of nieuwer (gratis in de App Store).
- Een Apple Watch met **watchOS 10** of nieuwer, gekoppeld aan je iPhone.
- Een **Apple ID**. Gratis volstaat om de app op je eigen horloge te zetten, maar dan moet je hem elke 7 dagen opnieuw installeren vanuit Xcode.
  Met een betaald Apple Developer-account (€99/jaar) blijft hij een jaar staan. Dan kun je hem ook via TestFlight of de App Store met anderen delen.

## Bouwen

```bash
brew install xcodegen      # eenmalig (Homebrew: https://brew.sh)
cd watch
xcodegen                   # maakt Wandelvrij.xcodeproj
open Wandelvrij.xcodeproj
```

In Xcode:
1. Selecteer het project › target **WandelvrijWatch** › *Signing & Capabilities* › kies bij **Team** je Apple ID. Doe hetzelfde voor **WandelvrijWidget**.
2. Krijg je een melding dat de bundel-ID bezet is? Vervang dan `org.wandelvrij` in `project.yml` door iets unieks (bv. `be.jouwnaam.wandelvrij`), en `group.org.wandelvrij` in `project.yml` en `Shared/SharedState.swift`. Voer daarna opnieuw `xcodegen` uit.
3. Zet je horloge in **ontwikkelaarsmodus** (Watch: Instellingen › Privacy en beveiliging › Ontwikkelaarsmodus).
4. Kies je Apple Watch als bestemming bovenaan en druk op ▶︎ (Run).

De complicatie toevoegen: houd je wijzerplaat ingedrukt › *Wijzig* › kies een complicatievak › **Wandelvrij**.

## Instellen

In `WandelvrijWatch/Models.swift` zet je `Config.baseURL` op het adres waar je de webapp host
(bv. `https://jouwnaam.github.io/wandelvrij/`). Zo ziet het horloge dezelfde gemeenschapsroutes als de iPhone-app.

## Opmerking

Deze broncode is geschreven zonder dat ze op een Mac gecompileerd kon worden. Geeft Xcode toch een fout? Plak de foutmelding in een issue of in een chat met Claude. Meestal gaat het om een kleine aanpassing.

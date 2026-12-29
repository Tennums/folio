# Folio als Mac-app

Een gewone Mac-app met je eigen Folio erin: een eigen venster en icoon, een menubalk met sneltoetsen, en boeken die je
vanuit Finder opent. De app opent de Folio op je server, dus de NAS, Zotero en je notities werken zoals in de browser, en
een nieuwe versie op de server komt vanzelf mee (soms pas de tweede keer dat je de app opent). Vanaf macOS 14, voor Apple silicon en Intel.

## Installeren

**Zelf bouwen** is het eenvoudigst: een app die je Mac zelf maakte, opent zonder waarschuwing. Je hebt enkel de
ontwikkelhulpmiddelen van Apple nodig (`xcode-select --install`), geen Xcode en geen ontwikkelaarsaccount.

```sh
git clone https://github.com/Tennums/folio.git && cd folio
./mac/build.sh
cp -R mac/build/Folio.app /Applications/
```

**Of downloaden:** op GitHub onder *Actions → Mac app*, bij de laatste run, staat onderaan *Folio-voor-Mac*. Die app is
niet door Apple gekeurd. Open ze één keer, sluit de melding, en kies dan *Systeeminstellingen → Privacy en beveiliging →
Open toch*.

De eerste keer vraagt Folio het adres waarmee je hem in je browser opent, en daarna de naam en het wachtwoord van je
Caddy. Het adres staat in de voorkeuren op je Mac, het wachtwoord in je sleutelhanger. Een ander adres: *Folio → Adres van
je Folio…*

## Goed om te weten

- **Zonder verbinding** opent de app ook, met de boeken die al op je Mac staan: wat je zelf toevoegde, wat uit Zotero kwam,
  en boeken van de NAS die je al eens opende. De eerste keer heeft ze je server nodig.
- Ze heeft haar eigen opslag, los van je browser. Notities en leesposities komen van de server; collecties uit Zotero kies
  je één keer opnieuw, en wat je zelf met **+** toevoegde, voeg je opnieuw toe.
- Een boek uit Finder openen (*Open met → Folio*, of sleep het op het icoon in het Dock) zet het op je plank en slaat het
  open. Dubbelklikken opent nog altijd je gewone app, tenzij je Folio in *Toon info → Open met* kiest.
- Na het opnieuw bouwen kan je Mac vragen of Folio de sleutelhanger mag gebruiken: kies *Sta altijd toe*.

## Sneltoetsen

Alles staat in de menubalk. De losse toetsen van Folio (`b`, `n`, `p`, spatie …) werken ook.

| | |
| --- | --- |
| ⌘O, ⇧⌘O | boeken of een map toevoegen |
| ⌘F, ⌘G | zoeken, volgende |
| ⌘→, ⌘← | bladzijde vooruit, terug |
| ⌘↓, ⌘↑ | het gekozen boek openen, terug naar de plank |
| ⌥⌘G, ⌘T | naar een bladzijde, inhoud en notities |
| ⌘D, ⇧⌘N, ⇧⌘M | bladwijzer, post-it, leesloep |
| ⌥⌘1 tot ⌥⌘4 | pen, potlood, markeerstift, gom |
| ⌘1, ⌘2, ⌘3 | de hele bibliotheek, alle boeken, de plank schikken |
| ⌘L, ⌘I, ⌘, | licht en kamer, over dit boek, instellingen |

## Voor wie eraan werkt

`Sources/bridge.js` loopt in de pagina en bedient Folio via zijn knoppen en toetsen; de rest is Swift met AppKit en WebKit.
`./mac/Tests/run.sh` bouwt een aparte testversie en doorloopt ze op je scherm, tegen een Folio met login op je eigen Mac.
GitHub doet hetzelfde bij elke pull request die de app of Folio zelf raakt.

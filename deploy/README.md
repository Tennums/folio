# Folio zelf hosten, met Zotero en je NAS

Folio is een webapp: elk toestel bewaart zijn eigen kopie van de boeken. De container biedt de app aan, geeft je
Zotero-bibliotheek en een map met boeken (je NAS) **alleen-lezen** door, en bewaart je notities, markeringen, bladwijzers
en leesposities, zodat ze op al je toestellen dezelfde zijn. De API-sleutel blijft op de server.

## Wat je nodig hebt

- een Docker-host op Proxmox (VM of LXC) waar Caddy al in Docker draait;
- een (sub)domein dat naar die Caddy wijst. HTTPS is nodig: zonder HTTPS werkt Folio niet offline en kan je het niet
  als app installeren;
- voor Zotero een sleutel: <https://www.zotero.org/settings/keys/new>, enkel *Allow library access*, geen schrijfrechten.

## Installeren

```sh
git clone https://github.com/Tennums/folio.git && cd folio
cp .env.example .env && chmod 600 .env
nano .env                       # CADDY_NETWORK, ZOTERO_API_KEY en/of BOOKS_PATH
docker compose up -d --build
docker compose logs folio       # "Folio on :8080, Zotero connected"
```

`CADDY_NETWORK` is het netwerk waar je Caddy-container al op zit (`docker network ls`). Bestaat er nog geen gedeeld
netwerk: `docker network create caddy && docker network connect caddy <naam-van-je-caddy-container>`, en voeg het ook toe
aan de compose-file van Caddy, anders is het weg wanneer die container opnieuw aangemaakt wordt.

Zet daarna het blok uit [Caddyfile.example](Caddyfile.example) in je Caddyfile, met je eigen domein en login, en herlaad:

```sh
docker exec -w /etc/caddy caddy caddy reload
```

**Draait Caddy op een andere machine of LXC?** Maak dan `compose.override.yaml` met het interne IP van de Docker-host,
gebruik `reverse_proxy 192.168.x.x:8080`, en laat de firewall van Proxmox enkel Caddy toe op die poort:

```yaml
services:
  folio:
    ports: ["192.168.x.x:8080:8080"]
    networks: !override [default]
```

## Waar staan je PDF's?

De titels, auteurs en collecties komen altijd van zotero.org. Voor de PDF's zelf probeert de server, in deze volgorde:

| Je synchroniseert bestanden via | Wat je instelt |
| --- | --- |
| Zotero Storage | niets extra |
| WebDAV (Nextcloud, NAS …) | `ZOTERO_WEBDAV_URL`, `_USER` en `_PASSWORD` |
| niets, maar de map staat op de server | `ZOTERO_STORAGE_DIR=/zotero-storage` en een mount, zie hieronder |

```yaml
# compose.override.yaml
services:
  folio:
    volumes: ["/pad/naar/Zotero/storage:/zotero-storage:ro"]
```

Gekoppelde bestanden (*linked files*) zitten niet in de Zotero-opslag en komen niet mee.

## Gebruiken met Zotero

**+ → From Zotero**, vink collecties aan, **Bring them in**. Elke collectie wordt een plank, de subcollecties worden
secties. Daarna haalt Folio op wat er in die collecties bijkomt: bij elke start, en om de tien minuten zolang het openstaat.

- Titel en auteurs komen uit het Zotero-item, niet uit de PDF. Heeft een item geen auteur, dan neemt Folio de editors.
- Verbeter je iets in Zotero, dan volgt Folio vanzelf. Een titel die je in Folio zelf aanpast, blijft
  staan tot dat veld in Zotero wijzigt.
- Houd een woord ingedrukt en kies het aanhalingsteken om tekst met auteur, titel, uitgave en pagina te kopiëren. De
  details van een boek hebben een link die het item in de Zotero-app opent, op een toestel waar die staat.
- Een PDF zonder bovenliggend item heeft geen metadata in Zotero; Folio leest dan de PDF zelf.
- Verwijderen in Zotero verwijdert niets in Folio, zodat je notities niet verdwijnen. Er wordt nooit iets naar Zotero
  geschreven.
- Elk toestel haalt zijn eigen kopie van de PDF's op. Kies de collecties dus op elk toestel één keer.

## Notities op al je toestellen

Markeringen, notities met pen en potlood, bladwijzers en leesposities staan op je server, in het volume `folio-data`. Je
hoeft er niets voor in te stellen: open Folio op elk toestel via hetzelfde adres. Wat al in een browser stond, gaat bij de
eerste keer openen naar de server. *Settings → Notes* zegt wanneer alles het laatst in orde was.

- **Offline** werkt alles zoals voordien. Wat je dan schrijft, gaat mee zodra Folio weer open is en je server bereikt.
- **Schreef je op twee toestellen in hetzelfde boek**, dan blijft alles van beide staan, ook op dezelfde bladzijde. Van
  twee leesposities telt de laatste.
- **Browsergegevens gewist?** Zodra een boek er weer staat, staan je notities er weer in. Boeken van de NAS komen vanzelf
  terug, collecties uit Zotero kies je opnieuw, en wat je zelf met **+** toevoegde, voeg je opnieuw toe.
- Een boek wordt herkend aan zijn bestand. Boeken die je met **+** toevoegt, gaan zelf niet naar de server: voeg hetzelfde
  bestand toe op je andere toestel en de notities komen erbij. Vervang je een bestand door een andere versie, dan is dat
  voor Folio een ander boek.
- Een boek verwijderen in Folio verwijdert het op dat toestel. De notities blijven op de server en op je andere toestellen.
- **E-books** krijgen overal dezelfde bladzijden: het toestel dat het boek eerst opende, zet zijn versie op de server. Had
  je voordien al op twee toestellen in hetzelfde e-book geschreven en verschilden de bladzijden, dan houdt elk toestel
  daar zijn eigen notities.
- Titels, kasten, kaften en instellingen blijven per toestel.
- Iedereen die bij Caddy inlogt, deelt dezelfde notities.

**Back-up:** neem het volume `folio-data` mee in de back-up van je VM of LXC. Een kopie van enkel de notities maak je zo:

```sh
docker exec folio node -e "require('fs').rmSync('/data/kopie.db', { force: true }); new (require('node:sqlite').DatabaseSync)('/data/notes.db').exec(\"VACUUM INTO '/data/kopie.db'\")"
docker cp folio:/data/kopie.db notities.db
```

`docker compose down -v` gooit het volume weg, en dus ook je notities op de server.

## Boeken op je NAS

Is de map van je NAS gemount op de Docker-host, zet dan het pad in `.env` en start opnieuw:

```sh
BOOKS_PATH=/mnt/nas/boeken      # in .env
docker compose up -d --build
docker compose logs -f folio    # "Books: 1200 books, 1200 to look into"
```

De server kijkt één keer in elk boek (titel, auteur, aantal bladzijden) en onthoudt dat in het volume `folio-data`. Bij
duizenden boeken over een netwerk kan dat even duren; de boeken verschijnen intussen al in Folio. Nieuwe boeken komen
vanzelf mee: de map wordt zolang Folio openstaat om de paar minuten opnieuw bekeken.

**Meteen vernieuwen:** kies **+ → Refresh the NAS**, of klik op het pijltje naast *NAS* in de instellingen. Folio bekijkt de
map dan direct opnieuw en zegt wat er nieuw, verplaatst, gewijzigd, hernoemd of verdwenen is. Boeken die eerder niet gelezen
konden worden, krijgen een nieuwe kans. Boeken die je in Folio verwijderd hebt, komen enkel terug via *Bring back what you
removed* in de instellingen.

- **Mappen worden kasten.** Elke map op het hoogste niveau is een kast (of meer kasten naast elkaar als ze vol is), de
  mappen eronder zijn de secties op de planken. Losse bestanden komen in *Books*. Zijn er heel veel kleine mappen, zoals
  een map per auteur, dan staan ze per letter samen.
- **Calibre:** staat er een `metadata.opf` naast het boek, dan komen titel, auteur, reeks, tags en korte inhoud daaruit. Pas je
  die aan in Calibre, dan neemt Folio dat over bij de volgende keer dat het de map bekijkt. Zonder `metadata.opf` gebruikt
  Folio wat er in de EPUB of het Kindle-boek zelf staat.
  - De boeken van een reeks staan naast elkaar, in de volgorde van de reeks, als je sorteert op toegevoegd, titel of
    auteur. Bij de andere volgordes, zoals kleur, grootte of je eigen volgorde, niet.
  - Heeft een boek een korte inhoud, dan staat er een ronde knop op de hoek van het boek vooraan. Daarmee, of met de toets
    **T**, draai je het om en lees je de achterkant. Is de tekst te lang voor het boek, dan staat hij volledig in de details.
- **PDF, EPUB en Kindle (MOBI, AZW, AZW3).** KFX, CBZ en andere formaten worden overgeslagen. Staat een boek met dezelfde
  bestandsnaam in meerdere formaten in één map, dan neemt Folio er één: eerst PDF, dan EPUB, AZW3, AZW en MOBI.
- **Een boek wordt pas opgehaald als je het opent** en blijft daarna op dat toestel, ook offline. De andere boeken staan
  er enkel met hun rug en, als je er dichtbij komt, hun omslag.
- **Er wordt nooit iets op de NAS geschreven**, ook je notities niet. Een boek verwijderen in Folio verwijdert het enkel daar. Verdwijnt een
  boek van de NAS, dan verdwijnt het uit Folio, behalve als je het ooit geopend hebt.
- De container leest de map als gebruiker 1000. Zegt Folio dat de map niet gelezen mag worden, geef die gebruiker dan
  leesrechten, of mount een SMB-share met `uid=1000`.
- Wordt de NAS pas gemount nadat Docker gestart is, dan ziet de container een lege map. `docker compose restart folio`
  lost dat op. Je boeken in Folio verdwijnen daar niet door.

### EPUB's en Kindle-boeken

Een EPUB, MOBI, AZW of AZW3 heeft geen vaste bladzijden. Folio zet het boek de eerste keer dat je het opent om naar bladzijden, op je eigen
toestel, en bewaart dat resultaat. Vanaf dan werkt alles zoals bij een PDF: markeren, notities, zoeken, vlaggen, exporteren.

- Voor je zo'n boek van de NAS opent, is het aantal bladzijden (en dus de dikte op de plank) een schatting.
- De opmaak van het boek blijft, maar in de lettertypes van Folio. De lettergrootte ligt vast; zoomen werkt wel.
- Boeken met kopieerbeveiliging (DRM) kunnen niet geopend worden, dus ook de meeste boeken uit de Kindle-winkel niet. Een digitaal watermerk is geen probleem.
- Oudere MOBI-bestanden bevatten minder opmaak dan een EPUB; dat zie je ook in Folio.
- Via **+** kan je ook zelf EPUB's en Kindle-boeken toevoegen, en ze komen mee uit Zotero.

### Rondlopen in de bibliotheek

Vanaf vier planken opent Folio met de hele bibliotheek: één wand van aaneengesloten kasten, met pilasters en een kroonlijst zoals in een klassieke bibliotheek. Sleep of scroll om erlangs te lopen, zoom
met de `+` en `-` of met twee vingers, en kies onderaan een kast om er recht naartoe te gaan. Klik op een boek en je
loopt tot bij zijn plank; van daaruit open je het. Met `Esc` of de knop met de kast ga je weer achteruit.

### Kasten volgens je Calibre-tags

Klik op de knop met de twee pijltjes en kies onder *Group* voor **Tag**. Elk onderwerp krijgt dan een kast, of een plank in een
gedeelde kast als er weinig boeken bij horen. Met *My shelves* sta je weer bij je mappen; daar verandert niets aan.

- **Elk boek staat op één plaats**, ook als het meerdere tags heeft. Folio begint bij de tag met de meeste boeken en verdeelt
  zo de rest. Een tag die op meer dan de helft van je boeken staat, zoals *Fictie*, komt pas als laatste aan de beurt.
- **Zelf kiezen:** onder de volgordes staat de lijst met je tags. Vink er een uit en die krijgt geen kast meer; de boeken gaan
  naar een andere tag die ze hebben. Vink er een aan en die krijgt altijd een kast, vóór de andere. *Choose for me* zet
  alles terug.
- De boeken van een reeks blijven samen, ook als hun tags verschillen.
- Tags met te weinig boeken (minder dan drie, bij een grote bibliotheek tot twaalf) staan samen in *Other subjects*, boeken
  zonder tag in *No tag*.
- Hiërarchische tags zoals `Geschiedenis.Oudheid` of `Fiction / Fantasy` worden een kast met secties.
- Pas je tags aan in Calibre, dan verhuist het boek bij de volgende keer dat Folio de map bekijkt. Folio schrijft zelf
  niets naar Calibre.
- Zoeken in je boekenlijst vindt ook tags, en de details van een boek tonen ze.
- Je keuze geldt per toestel, zoals de rest van de inrichting.

## Op je Mac

Er is een Mac-app rond je eigen Folio, met een menubalk, sneltoetsen en boeken uit Finder: [mac/README.md](../mac/README.md).

## Bijwerken

```sh
git pull && docker compose up -d --build
```

Wie `js/`, `css/` of andere bestanden van de app aanpast, draait `node tools/build-sw.mjs` voor de commit.

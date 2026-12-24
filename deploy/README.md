# Folio zelf hosten, met Zotero

Folio is een webapp zonder databank: boeken, notities en leesposities staan in de browser van elk toestel. De container
doet twee dingen: de app aanbieden, en je Zotero-bibliotheek **alleen-lezen** doorgeven. De API-sleutel blijft op de
server.

## Wat je nodig hebt

- een Docker-host op Proxmox (VM of LXC) waar Caddy al in Docker draait;
- een (sub)domein dat naar die Caddy wijst. HTTPS is nodig: zonder HTTPS werkt Folio niet offline en kan je het niet
  als app installeren;
- een Zotero-sleutel: <https://www.zotero.org/settings/keys/new>, enkel *Allow library access*, geen schrijfrechten.

## Installeren

```sh
git clone https://github.com/Tennums/folio.git && cd folio
cp .env.example .env && chmod 600 .env
nano .env                       # CADDY_NETWORK en ZOTERO_API_KEY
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

## Gebruiken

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
- Elk toestel haalt zijn eigen kopie van de PDF's op, en notities blijven op dat toestel. Neem een back-up via
  *Settings → Backup*.

## Bijwerken

```sh
git pull && docker compose up -d --build
```

Wie `js/`, `css/` of andere bestanden van de app aanpast, draait `node tools/build-sw.mjs` voor de commit.

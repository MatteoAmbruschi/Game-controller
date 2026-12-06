# Swing Golf — il tuo vecchio Android come motion controller

Un gioco di golf 3D giocato con **lo swing vero**: il telefono legge giroscopio e accelerometro
a centinaia di Hz e li manda al PC via Wi-Fi (UDP). Sul PC il servizio Node esegue la partita e il client
**Unreal Engine 5** la disegna; per giocare sulla TV collega il PC con un cavo HDMI.

```
[Telefono: app Kotlin]  --UDP ~400 Hz-->  [PC: servizio Node]  --WebSocket /display-->  [Client Unreal]
 sensori + pulsanti       <--vibrazione/testi--  swing, fisica, partita       scena 3D + HUD web sovrapposto
```

## Avvio rapido
Dal pacchetto: doppio clic su `Gioca.cmd` (o `Buca pilota.cmd`). Dai sorgenti:
```powershell
npm install
npm run desktop:package -- -EngineRoot D:/Games/Fortnite/UE_5.8   # compila il client Unreal (una volta)
npm run desktop          # avvia servizio + client (usa l'ultimo pacchetto in desktop/dist)
npm run dev              # solo servizio, con l'HUD servito da Vite (hot-reload), per sviluppare l'HUD
```
La console stampa il link all'APK per il telefono.

**Prima volta:** apri le porte nel firewall, solo verso la rete locale (chiede l'amministratore):
```powershell
pwsh -File scripts/firewall.ps1
```

## Il controller (telefono)
- Compila: `npm run apk` → `dist-apk/swing-controller.apk`
- Installa via USB: `npm run install-apk`. Sul telefono servono *Opzioni sviluppatore → Debug USB*
  e, su MIUI, anche *Installa tramite USB*.
- Senza cavo: dal browser del telefono apri `http://IP-DEL-PC:8080/controller.apk` e installalo.
- Apri **Swing Controller**: trova il PC da solo sulla stessa rete Wi-Fi. Con ⚙ puoi impostare l'IP a mano.

Toolchain Android (già installata da `scripts/setup-android.ps1`): JDK 17, SDK in `D:\Android\sdk`,
Gradle in `D:\Android\gradle`.

## Come si gioca
Il golfista **segue sempre il telefono**: alzi il telefono e la mazza si alza. Non serve premere niente per tirare.
1. Sul titolo scegli i giocatori con **▲ ▼** (fino a 4) e premi **A** (oppure Invio). Ogni telefono collegato è
   un giocatore. Se i giocatori sono più dei telefoni, i telefoni si passano di mano: si gioca **un tiro a testa**
   (G1, G2, G3…, saltando chi ha già imbucato). Quando tocca a un altro giocatore sullo stesso telefono compare
   "Tocca a G2 — passa il telefono": il tiro si sblocca solo quando il nuovo giocatore preme **A**, così passarsi
   il telefono non fa partire colpi. Sul titolo **◀ ▶** cambia il numero di buche (9 o 3) e **B** la grafica.
2. Impugna il telefono come una mazza: **retro nel palmo, schermo in alto**. L'inclinazione naturale (~30° dalla
   verticale) vale "mazza dritta"; va bene qualunque inclinazione tra 0° e ~60°, perché il riferimento si fissa quando stai fermo.
3. Resta fermo un attimo (circa 0,2 s). L'indicatore a destra diventa verde: **PRONTO**, e il telefono vibra.
4. Fai lo swing: backswing (l'indicatore diventa giallo), poi giù veloce. Il colpo parte quando la mazza
   ripassa dalla verticale:
   - la **velocità** dà la potenza, ed è mostrata in tempo reale;
   - la **faccia** (rotazione del polso all'impatto) decide soprattutto dove parte la palla;
   - la **traiettoria** (se la mazza scende sullo stesso piano del backswing o arriva "da fuori" o "da dentro")
     insieme alla faccia decide la curva: faccia chiusa rispetto alla traiettoria = curva a sinistra, aperta = a destra.
     Faccia e traiettoria sono misurate rispetto alla linea di tiro, ricavata dalla direzione del tuo backswing,
     quindi funziona anche per i mancini;
   - **punto dolce**: faccia dritta (entro ~4°), traiettoria regolare e potenza tra 90% e 108% → vibrazione speciale.
   - Non serve passare dalla verticale: il colpo scatta al picco di velocità, anche se il telefono frena prima
     (è quello che succede quasi sempre: nessuno vuole lanciare il telefono).
5. Per evitare colpi accidentali, i movimenti piccoli (sotto la soglia di backswing, il pallino sull'arco),
   il telefono tenuto quasi orizzontale (oltre 70°) o una pausa lunga a metà swing non tirano.
6. **◀ ▶** per mirare, **▲ ▼** per cambiare mazza, **B** per la vista dall'alto, **A** tenuto durante il volo
   per accelerare.

Taratura sugli swing reali (33 colpi registrati col Mi Note 10 Lite): il 100% vale **22 rad/s** di picco per lo
swing pieno e **8 rad/s** per il putt. Il giroscopio di questo telefono dichiara 17,45 rad/s ma in realtà satura a
**20,02**: il livello vero viene appreso dai dati (il valore a cui il segnale resta incollato). Quasi tutti gli
swing pieni saturano: in quel caso la velocità si stima dalla velocità media del downswing (angolo / durata,
non satura mai) × 1,4, il rapporto picco/media misurato sugli swing non saturi. Le soglie sono in
`game/src/input/swing.ts` (`FULL_SWING`, `PUTT_SWING`) e si cambiano senza ricompilare l'app.

### Precisione del controller: come funziona
- **Orientamento** (`game/src/input/ahrs.ts`): filtro ispirato a [x-io Fusion](https://github.com/xioTechnologies/Fusion)
  (MIT) su giroscopio a 400 Hz e accelerometro. Prevede la **reiezione delle accelerazioni**: durante lo swing la
  forza centripeta non falsa la verticale. Corregge anche l'**offset** residuo del giroscopio nei momenti di
  immobilità, quindi niente deriva.
- **Saturazione**: quando un asse è al fondo scala il valore viene estrapolato dal tratto precedente, in modo
  prudente (al massimo +25%). Verificato confrontando l'inclinazione finale con l'accelerometro: negli swing reali
  il picco supera di poco il fondo scala.
- **Faccia**: rotazione attorno all'asta *vera*, cioè la direzione perpendicolare a tutte le rotazioni dello swing
  (autovettore minimo di Σ ωωᵀ su backswing e downswing, campioni saturi compresi), non all'asta ipotizzata
  dall'impugnatura (che sui dati reali sbagliava di 20–90°). Nello swing pieno la faccia si legge all'istante
  dell'impatto (picco di velocità, o centro della finestra satura), non al rilevamento ~30 ms dopo, quando il polso
  ha già ruotato; nel putt al rilevamento (la mazza ripassa dal basso). Sugli swing saturi reali la dispersione della
  faccia è scesa da ±16° a ±8°. L'affidabilità viene da quanto gira la faccia dentro la finestra satura (l'istante
  esatto lì non si conosce): se è poco affidabile nel gioco conta meno e si aggiunge un po' di dispersione.
- **Grafica fluida**: il golfista usa il [filtro 1€](https://gery.casiez.net/1euro/) (libreria `1eurofilter`, BSD-3).
  È fermo all'address e senza ritardo percepibile durante lo swing. Il rilevamento usa i dati grezzi.
- **Vibrazioni** (app ≥ 1.2): effetti diversi per pronto, tocca a te, impatto (più forte con la potenza),
  punto dolce, in buca, acqua/fuori limite. Con l'app 1.1 il server manda una vibrazione semplice equivalente.

Senza telefono: tieni premuto il mouse, trascina in giù (backswing) e poi in su veloce.

## Strumenti
- `http://localhost:8080/debug.html`: grafici live del giroscopio, Hz, intervallo mediano/p99,
  RTT, latenza telefono→server, pacchetti persi, ed esito di ogni swing (velocità, faccia, tempo).
- **Registrare swing reali**: con `/debug.html` aperto ogni swing del telefono viene salvato in `recordings/`
  (da 1,5 s prima del backswing a 0,8 s dopo l'impatto). Il pulsante "Salva ultimi 12 s" registra a mano.
- **Ogni colpo giocato col telefono** viene salvato in `recordings/` anche dal gioco (`--no-record` sul servizio per
  disattivare).
- `npm run replay [file…]`: ripassa le registrazioni nel rilevatore attuale e le confronta con il risultato avuto
  in gioco (velocità di picco e media, potenza, faccia, traiettoria, saturazione). I putt (`…-p.json`) usano il
  profilo putter.
- `node scripts/trace.ts recordings/<file>.json`: traccia campione per campione (fase, angolo, velocità).
- `tests/real-swings.test.ts`: regressione su 9 swing reali (in `tests/fixtures/swings/`).
- `npm run sim`: telefono simulato via UDP, con uno swing ogni 6 s.
- `npm test`: test unitari (protocollo, dedup, AHRS e saturazione, rilevatore di swing, fisica).
- Partita automatica con schermate: vedi le opzioni di test più sotto (`SWING_AUTOSTART`, `SWING_AUTOSWING`,
  `SWING_SHOTS`).

## Il gioco su PC/TV (Windows, Unreal Engine 5)
La partita (rilevamento dello swing, fisica a 240 Hz, turni, punteggi) gira nel **servizio locale** Node
(`server/src/index.ts`, logica in `server/src/display.ts` e `game/src/golf/`), quindi uno swing registrato dà lo stesso
esito nei test e in gioco. Il servizio manda 60 volte al secondo, sul WebSocket locale
`/display`, la posizione della telecamera, della palla e dei pezzi del golfista, la linea di mira e i suoni/HUD da
eseguire (`shared/display.ts`). Il client grafico interpola fra i frame.

- `npm run desktop` avvia servizio e client grafico con un solo comando (`npm run desktop:pilot` = solo buca 2, la pilota).
  Avvia il client nativo (`Windows/SwingGolf/Binaries/Win64/SwingGolf.exe`; `Windows/SwingGolf.exe` è solo un
  avviatore): nel pacchetto quello accanto, dai sorgenti quello dell'ultimo pacchetto in `desktop/dist`. Il telefono si
  collega come sempre.
- **TV**: collega il PC con un cavo HDMI (latenza minima). Duplicare lo schermo senza fili (Miracast, Steam Link)
  funziona ma aggiunge ritardo.
- **Campo**: `npm run desktop:assets` ricava dalle definizioni delle buche (`game/src/golf/holes.ts`) terreno, superfici,
  acqua, bandiera, alberi e golfista in glTF (`game/dist/course/`). Sono gli stessi vertici della fisica, quindi la sponda
  visibile coincide con il limite dell'acqua e la pendenza del green è quella del putt. Texture e cielo: Poly Haven CC0
  (`desktop/CREDITS.md`).
- **Leggere il campo**: il terreno vira al giallo dove la pendenza supera ~3% e all'arancio oltre ~10%. Sul green una
  griglia da 1 m e trattini che scorrono verso valle (più veloci dove è più ripido) mostrano da che parte scende il putt;
  l'HUD indica salita/discesa e caduta laterale sotto la palla. Palla e buca sono disegnate più grandi del vero (buca
  di 10 cm di raggio anche nella fisica); in multiplayer ogni palla ha il colore del giocatore e il cambio di turno
  sullo stesso telefono resta a tutto schermo finché non si preme A. Il materiale è `M_Terrain` in `build_content.py`.
- **Grafica**: sul titolo, "Opzioni grafiche" offre i preset Automatico/Basso/Medio/Alto e, per ciascuno, risoluzione
  interna, ombre, riflessi e densità della vegetazione decorativa, con "Ripristina preset". Le preferenze restano salvate.
  Automatico parte dai valori di Alto e, se per 3 s gli fps restano sotto 55, scende a quelli di Medio e poi di Basso.
  La qualità non cambia l'esito dei colpi (verificato in `tests/desktop.test.ts`).
- **Prestazioni misurate** (buca pilota, 1920×1080 in finestra, AMD RX 6700 XT, swing, volo sopra il lago e atterraggio):
  Basso ~185 fps (5,4 ms, GPU 4,4 ms), Medio ~143 fps (7,0 ms, GPU 6,1 ms), Alto ~125 fps (8,0 ms, GPU 7,3 ms).
  Nessuno scatto durante il gioco; un solo picco di ~110 ms alla prima comparsa della scena.
- **Client Unreal** (`desktop/`, UE 5.8): `GolfMode.cpp` disegna la scena dai frame del servizio. L'HUD e i menu sono la
  pagina web sovrapposta in trasparenza. `desktop/build_content.py` importa gli asset glTF e crea il livello. Requisiti:
  Unreal Engine 5.8 (Epic Games Launcher), Visual Studio 2026 con "Sviluppo di giochi con C++" e il singolo componente
  "MSVC Build Tools v14.50" + ATL (UE 5.8 preferisce la 14.50: con le versioni successive la libreria `hash_map` manca).
  Il progetto usa Shader Model 5, quindi niente Nanite (con SM5 Unreal disegnerebbe una versione molto semplificata del
  terreno). I materiali degli alberi sono del progetto perché le mesh istanziate richiedono un flag apposito.
- **Opzioni di test** del client e del servizio (variabili d'ambiente): `SWING_AUTOSTART=<ms>` avvia la partita
  (con `SWING_PLAYERS=n` giocatori sulla tastiera),
  `SWING_AUTOSWING=<rad/s>` gioca swing sintetici, `SWING_QUALITY=low|medium|high|auto` forza un preset senza salvarlo,
  `SWING_SHOTS=12,20` salva schermate in `Saved/Shots` e poi chiude il gioco, `SWING_CAMERA=x,y,z,lx,ly,lz` fissa la
  telecamera, `SWING_NO_OVERLAY=1` toglie l'HUD web. Il log `LogGolf: perf` riporta fps e tempi ogni 2 s.
- **Pacchetto**: `npm run desktop:package` compila il client Unreal e crea `desktop/dist/SwingGolf-Unreal-….zip`.
  Usa `-EngineRoot <cartella UE_5.8>` (o la variabile `UE_ROOT`) se l'engine non è nel registro. Nel pacchetto:
  `Gioca.cmd` e `Buca pilota.cmd` (Node incluso).

## Latenza: cosa conta
- Telefono e PC sulla stessa rete, possibilmente a 5 GHz. Se il PC può, collegalo via cavo al router.
- Sulla TV attiva la **modalità gioco**: il ritardo dello schermo spesso supera tutto il resto della catena.
- Le VPN (es. NordVPN/NordLynx) possono bloccare la LAN: abilita "rete locale visibile" o disattivala.
- Il riconoscimento dello swing usa i timestamp del sensore del telefono, quindi il jitter del Wi-Fi
  non altera potenza e direzione; ritarda solo l'istante in cui la palla parte.

## Musica e suoni
Musica di sottofondo (una per il menu, una per il percorso, con dissolvenza), cinguettii sul percorso, jingle
(birdie, par, bogey, acqua, cambio turno), voce dell'annunciatore ("Hole number 3", "Birdie!", "Out of bounds"),
applausi della folla e suoni d'interfaccia. Durante voci e jingle la musica si abbassa da sola.
Il colpo della mazza, i rimbalzi e gli alberi restano generati in tempo reale (cambiano con la forza del colpo).
**−** sul telefono (o **M** sulla tastiera) attiva o disattiva musica e ambiente.

Tutti i file sono gratuiti e vengono da OpenGameArt.org: CC0 (Kenney, hernandack, pmiller, isaiah658, rubberduck)
e CC-BY 4.0 (folla: Gregor Quendel; voci: vircon32), citati nella schermata titolo. Elenco completo con link in
`game/public/audio/CREDITS.md`. Per cambiare un suono basta sostituire il file con lo stesso nome.

## Struttura
```
android/     app controller (Kotlin, nessuna libreria esterna)
server/      servizio Node (UDP + HTTP + WebSocket + partita), TypeScript eseguito nativamente da Node ≥ 23
shared/      protocollo condiviso (vedi protocol/PROTOCOL.md)
game/        logica di gioco e HUD (Vite): input/ (swing), net/ (controller), golf/ (percorso, fisica, partita)
desktop/     client Unreal Engine 5 per PC/TV (C++, configurazione, import asset, Art/ con texture CC0)
tests/       vitest
scripts/     setup Android, build APK, firewall, simulatore, asset e pacchetto desktop
```

# Swing Golf — il tuo vecchio Android come motion controller

Un gioco di golf 3D giocato con **lo swing vero**: il telefono legge giroscopio e accelerometro
a centinaia di Hz e li manda al PC via Wi-Fi (UDP). Il PC fa da server; il gioco gira nel browser
del PC **o della TV** (`http://IP-DEL-PC:8080`).

```
[Telefono: app Kotlin]  --UDP ~400 Hz-->  [PC: server Node]  --WebSocket-->  [Browser PC / TV]
 sensori + pulsanti       <--vibrazione/testi--   relay, ping, clock sync         Three.js + fisica
```

## Avvio rapido
```powershell
npm install
npm run dev          # sviluppo (Vite con hot-reload) su http://localhost:8080
npm start            # build ottimizzata + server (consigliato per la TV)
```
La console stampa l'indirizzo da aprire sulla TV e il link all'APK.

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
1. Sul titolo premi **A** (oppure Invio). Ogni telefono collegato è un giocatore (massimo 4, a turni).
2. Impugna il telefono come una mazza: **retro nel palmo, schermo in alto**. L'inclinazione naturale (~30° dalla
   verticale) vale "mazza dritta"; va bene qualunque inclinazione tra 0° e ~60°, perché il riferimento si fissa quando stai fermo.
3. Resta fermo un attimo (circa 0,2 s). L'indicatore a destra diventa verde: **PRONTO**, e il telefono vibra.
4. Fai lo swing: backswing (l'indicatore diventa giallo), poi giù veloce. Il colpo parte quando la mazza
   ripassa dalla verticale:
   - la **velocità** dà la potenza, ed è mostrata in tempo reale;
   - la **rotazione del polso** all'impatto (faccia aperta o chiusa) manda la palla a destra o a sinistra.
5. Per evitare colpi accidentali, i movimenti piccoli (sotto la soglia di backswing, il pallino sull'arco),
   il telefono tenuto quasi orizzontale (oltre 70°) o una pausa lunga a metà swing non tirano.
6. **◀ ▶** per mirare, **▲ ▼** per cambiare mazza, **B** per la vista dall'alto, **A** tenuto durante il volo
   per accelerare.

La potenza piena si adatta al fondo scala del giroscopio: sul Mi Note 10 Lite (17,4 rad/s) il 100% vale circa 14,8 rad/s.
Le soglie sono in `game/src/input/swing.ts` (`FULL_SWING`, `PUTT_SWING`) e si cambiano senza ricompilare l'app.

Senza telefono: tieni premuto il mouse, trascina in giù (backswing) e poi in su veloce.

## Strumenti
- `http://localhost:8080/debug.html`: grafici live del giroscopio, Hz, intervallo mediano/p99,
  RTT, latenza telefono→server, pacchetti persi, ed esito di ogni swing (velocità, faccia, tempo).
- `npm run sim`: telefono simulato via UDP, con uno swing ogni 6 s.
- `npm test`: test unitari (protocollo, dedup, rilevatore di swing, fisica).
- `node scripts/e2e.mjs <cartella> [secondi] [url]`: partita automatica in Chrome headless con screenshot.
- Grafica: sul titolo con ▲▼ (`auto`/`low`/`medium`/`high`), oppure `?q=low` nell'URL.
  `auto` scende a `low` se gli fps restano sotto 40.

## Latenza: cosa conta
- Telefono e PC sulla stessa rete, possibilmente a 5 GHz. Se il PC può, collegalo via cavo al router.
- Sulla TV attiva la **modalità gioco**: il ritardo dello schermo spesso supera tutto il resto della catena.
- Le VPN (es. NordVPN/NordLynx) possono bloccare la LAN: abilita "rete locale visibile" o disattivala.
- Il riconoscimento dello swing usa i timestamp del sensore del telefono, quindi il jitter del Wi-Fi
  non altera potenza e direzione; ritarda solo l'istante in cui la palla parte.

## Struttura
```
android/     app controller (Kotlin, nessuna libreria esterna)
server/      server Node (UDP + HTTP + WebSocket), TypeScript eseguito nativamente da Node ≥ 23
shared/      protocollo condiviso (vedi protocol/PROTOCOL.md)
game/        gioco (Vite + three.js): input/ (swing), net/ (controller), golf/ (percorso, fisica, scena)
tests/       vitest
scripts/     setup Android, build APK, firewall, simulatore, e2e
```

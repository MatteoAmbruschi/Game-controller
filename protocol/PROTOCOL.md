# Protocollo Swing Controller (v1)

Tutto **little-endian**. Implementazioni: `shared/protocol.ts`, `server/src/udp.ts`,
`android/.../Engine.kt`.

## Trasporto
| Tratta | Trasporto | Porta |
|---|---|---|
| Telefono ⇄ PC | UDP unicast (discovery: broadcast) | 47800 (PC) |
| PC ⇄ browser (display) | WebSocket binario + JSON, `TCP_NODELAY` | 8080 `/ws` |

Il telefono marca i pacchetti con DSCP EF (`0xB8`) → coda WMM *voice* sul Wi-Fi,
e tiene un `WifiLock` `WIFI_MODE_FULL_LOW_LATENCY` (niente power-save del Wi-Fi).

## Header UDP (12 byte)
| off | tipo | campo |
|---|---|---|
| 0 | u8×2 | magic `'S' 'W'` (0x53 0x57) |
| 2 | u8 | versione = 1 |
| 3 | u8 | tipo |
| 4 | u32 | id controller (casuale, persistente sul telefono) |
| 8 | u32 | seq |

## Telefono → PC
**HELLO `0x01`** — ogni 1 s (ogni 0,5 s finché non connesso, in broadcast su subnet e 255.255.255.255).
Payload: `f32 gyroMaxRange (rad/s)`, `u8 len`, `nome utf8`, poi (app ≥ 1.2) `u8 capacità`, `u16 versionCode`.
Capacità: bit 0 = supporta RUMBLE_FX. Il server legge i campi extra solo se presenti.

**SENS `0x02`** — uno per ogni evento del giroscopio (200–500 Hz).
`seq` = indice dell'ultimo campione. Payload: `u16 pulsanti`, `u8 n (≤3)`, `u8 pad`,
poi `n` campioni dal più vecchio (seq−n+1 … seq), 48 byte ciascuno:

| off | tipo | campo |
|---|---|---|
| 0 | i64 | timestamp sensore (ns, `SensorEvent.timestamp`, clock `elapsedRealtimeNanos`) |
| 8 | f32×4 | quaternione GAME_ROTATION_VECTOR (x, y, z, w) |
| 24 | f32×3 | giroscopio (rad/s, frame dispositivo) |
| 36 | f32×3 | accelerometro (m/s², con gravità) |

Ridondanza: ogni campione viaggia in 3 pacchetti consecutivi; il server scarta i duplicati per seq
(`SeqTracker`), quindi la perdita di un pacchetto isolato non perde dati.

**PONG `0x04`** — risposta immediata al PING: `f64 eco del tempo server (ms)`, `i64 elapsedRealtimeNanos`.

Pulsanti: A=1 B=2 SU=4 GIÙ=8 SINISTRA=16 DESTRA=32 PIÙ=64 MENO=128.

## PC → Telefono
| tipo | payload |
|---|---|
| WELCOME `0x10` (risposta a HELLO) | `u8 giocatore`, `u8 r,g,b`, `u16 rtt×10` |
| PING `0x11` (ogni 250 ms) | `f64 tempo server (ms)` |
| RUMBLE `0x12` | `u16 durata ms`, `u8 ampiezza 1–255` |
| TEXT `0x13` (inviato 2 volte) | `u8 len`, testo utf8 |
| RUMBLE_FX `0x14` (app ≥ 1.2) | `u8 effetto`, `u8 intensità 1–255` |

Effetti RUMBLE_FX (forme d'onda definite nell'app, scalate dall'intensità): 1 = pronto (click),
2 = impatto (colpo + coda smorzata), 3 = punto dolce (colpo netto), 4 = errore (due colpi sordi),
5 = in buca (tre impulsi crescenti), 6 = tocca a te (doppio tocco). Ai telefoni che non annunciano
la capacità il server manda un RUMBLE semplice equivalente.

Il server stima RTT e offset di clock (dal PING con RTT minimo), da cui la latenza
telefono→server di ogni campione (`latencyMs`, visibile in `/debug.html`).

## Server → browser (WebSocket)
Frame binario campioni: `u8 kind=1`, `u8 giocatore`, `u16 pulsanti`, `u8 n`, `u8×3 pad`,
poi `n × (f64 t_ms, f32×10)`. Inoltrati appena arrivano, senza batching.
JSON: `{t:'controllers', list}` (stato/statistiche), `{t:'hello', lanUrls, apkAvailable}`.

## Browser → server
JSON: `{t:'rumble', player, ms, amp}`, `{t:'text', player, text}`.

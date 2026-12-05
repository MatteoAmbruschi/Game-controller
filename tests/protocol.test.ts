import { describe, expect, it } from 'vitest';
import { buildPacket, parseHeader, parseSens, SeqTracker } from '../server/src/udp.ts';
import { decodeWsSamples, encodeWsSamples, HEADER_SIZE, SAMPLE_SIZE, T_SENS } from '../shared/protocol.ts';

function sensPacket(id: number, seq: number, n: number, buttons: number) {
  const payload = Buffer.alloc(4 + n * SAMPLE_SIZE);
  payload.writeUInt16LE(buttons, 0); payload[2] = n;
  for (let i = 0; i < n; i++) {
    const o = 4 + i * SAMPLE_SIZE;
    payload.writeBigInt64LE(BigInt(1_000_000_000 + (seq - n + 1 + i) * 2_500_000), o);
    for (let k = 0; k < 10; k++) payload.writeFloatLE(k + i * 0.5, o + 8 + k * 4);
  }
  return buildPacket(T_SENS, id, seq, payload);
}

describe('protocollo UDP', () => {
  it('parsa header e campioni SENS', () => {
    const b = sensPacket(0xabcdef, 10, 3, 5);
    const h = parseHeader(b)!;
    expect(h).toEqual({ type: T_SENS, id: 0xabcdef, seq: 10 });
    const p = parseSens(b, h)!;
    expect(p.buttons).toBe(5);
    expect(p.samples.map((s) => s.seq)).toEqual([8, 9, 10]);
    expect(p.samples[2].s.t).toBeCloseTo(1025, 6);
    expect(p.samples[0].s.qw).toBe(3);
  });

  it('rifiuta pacchetti malformati', () => {
    expect(parseHeader(Buffer.from('ciao'))).toBeNull();
    const b = sensPacket(1, 1, 3, 0).subarray(0, HEADER_SIZE + 20);
    expect(parseSens(b, parseHeader(b)!)).toBeNull();
  });

  it('dedup della ridondanza e conteggio dei persi', () => {
    const t = new SeqTracker();
    const acc: number[] = [];
    // pacchetti con 3 campioni: seq 2 (0,1,2), 3 (1,2,3), [4 perso], 5 (3,4,5), 9 (7,8,9)
    for (const last of [2, 3, 5, 9]) for (let s = last - 2; s <= last; s++) if (t.accept(s)) acc.push(s);
    expect(acc).toEqual([0, 1, 2, 3, 4, 5, 7, 8, 9]);
    expect(t.lost).toBe(1); // solo il 6 è davvero perso
  });

  it('round-trip del frame WebSocket', () => {
    const s = { t: 1234.5, qx: 0.1, qy: 0.2, qz: 0.3, qw: 0.9, gx: 1, gy: -2, gz: 3, ax: 0, ay: 9.81, az: 0 };
    const d = decodeWsSamples(encodeWsSamples(2, 7, [s, s]))!;
    expect(d.player).toBe(2); expect(d.buttons).toBe(7); expect(d.samples).toHaveLength(2);
    expect(d.samples[1].t).toBe(1234.5); expect(d.samples[1].gy).toBeCloseTo(-2);
  });
});

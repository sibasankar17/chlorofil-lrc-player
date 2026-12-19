import assert from "node:assert/strict";
import test from "node:test";
import {
  alignWordsInLines,
  detectActiveRegions,
  syllableWeight,
} from "../app/src/player/localWordSync";

test("syllableWeight assigns larger weights to multi-syllable words", () => {
  assert.ok(syllableWeight("melody") > syllableWeight("sky"));
  assert.ok(syllableWeight("forever") > syllableWeight("I"));
  assert.ok(syllableWeight("नमस्ते") >= 1);
});

test("detectActiveRegions groups contiguous vocal energy spans and skips silence", () => {
  const rate = 10; // 100 ms per bin
  // 0..1s silence, 1..2s active, 2..3s silence, 3..4s active
  const peaks = [
    ...Array<number>(10).fill(5),
    ...Array<number>(10).fill(180),
    ...Array<number>(10).fill(5),
    ...Array<number>(10).fill(200),
  ];
  const regions = detectActiveRegions(peaks, rate, 0, 4);
  assert.equal(regions.length, 2);
  assert.ok((regions[0]?.start ?? 0) >= 0.9 && (regions[0]?.end ?? 0) <= 2.1);
  assert.ok((regions[1]?.start ?? 0) >= 2.9 && (regions[1]?.end ?? 0) <= 4.1);
});

test("alignWordsInLines produces ordered, non-overlapping words with scores and voice energy", () => {
  const rate = 10;
  const peaks = Array<number>(120).fill(15);
  // Strong vocal energy from 1s to 3.5s and from 5s to 7s
  for (let i = 10; i < 35; i++) peaks[i] = 190;
  for (let i = 50; i < 70; i++) peaks[i] = 210;

  const lines = [
    { id: "l1", start: 1.0, text: "Floating over silent skies", music: false },
    { id: "l2", start: 5.0, text: "Morning light returns", music: false },
  ];

  const aligned = alignWordsInLines(lines, peaks, rate, 12);
  assert.equal(aligned.length, 2);

  const l1 = aligned[0]?.words ?? [];
  assert.equal(l1.length, 4);
  for (let i = 0; i < l1.length; i++) {
    const w = l1[i];
    assert.ok(w);
    assert.ok(w.end > w.start, `word ${w.text} should have positive duration`);
    assert.ok((w.score ?? 0) > 0 && (w.score ?? 0) <= 1);
    assert.ok((w.voice ?? 0) > 0.3, `word ${w.text} should pick up strong vocal energy`);
    if (i > 0) {
      assert.ok(w.start >= (l1[i - 1]?.end ?? 0) - 0.01, "words should remain ordered");
    }
  }

  const l2 = aligned[1]?.words ?? [];
  assert.equal(l2.length, 3);
  assert.ok((l2[0]?.start ?? 0) >= 5.0);
  assert.ok((l2[2]?.end ?? 0) <= 12);
});

test("syllableWeight handles Devanagari aksharas without over-counting matras", () => {
  const dil = syllableWeight("दिल");
  const kya = syllableWeight("क्या");
  const kare = syllableWeight("करे");
  const namaste = syllableWeight("नमस्ते");
  assert.ok(dil >= 1.5 && dil <= 2.5, `expected ~2 for दिल, got ${dil}`);
  assert.ok(kya >= 1.1 && kya <= 2.0, `expected ~1.5 for क्या, got ${kya}`);
  assert.ok(kare > dil, `expected करे (${kare}) > दिल (${dil})`);
  assert.ok(namaste > dil, `expected नमस्ते (${namaste}) > दिल (${dil})`);
});

test("alignWordsInLines uses DP energy mass to snap boundaries to vocal valleys", () => {
  const rate = 20; // 50 ms frames
  const peaks = Array<number>(120).fill(5);
  // First word "Hold" has a long sustained note (1.0s..2.8s), valley dip at 2.8s..2.95s,
  // second word "me" is short (2.95s..3.5s)
  for (let i = 20; i < 56; i++) peaks[i] = 200;
  for (let i = 56; i < 59; i++) peaks[i] = 18;
  for (let i = 59; i < 70; i++) peaks[i] = 195;

  const lines = [
    { id: "dp1", start: 1.0, text: "Hold me", music: false },
    { id: "dp2", start: 4.0, text: "now", music: false },
  ];
  const aligned = alignWordsInLines(lines, peaks, rate, 6);
  const words = aligned[0]?.words ?? [];
  assert.equal(words.length, 2);
  const hold = words[0];
  const me = words[1];
  assert.ok(hold && me);
  // "Hold" should stretch meaningfully longer than "me" and snap right near the 2.8..2.95s valley
  const holdDur = hold.end - hold.start;
  const meDur = me.end - me.start;
  assert.ok(holdDur > meDur, `expected Hold (${holdDur}s) to stretch longer than me (${meDur}s)`);
  assert.ok(me.start >= 2.65 && me.start <= 3.05, `expected me start near 2.8-2.95s valley, got ${me.start}s`);
});

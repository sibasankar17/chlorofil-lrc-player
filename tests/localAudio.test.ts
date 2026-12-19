import test from "node:test";
import assert from "node:assert/strict";
import {
  baseStem,
  formatBytes,
  inferAudioMimeType,
  isLocalAudioFile,
  isLocalSongId,
  isLyricsFile,
  localSongIdForFile,
  parseAudioFilename,
} from "../app/src/player/localAudio.ts";

test("isLocalSongId recognizes local prefix only", () => {
  assert.equal(isLocalSongId("local:track.mp3:1024:1"), true);
  assert.equal(isLocalSongId("demo-song-1"), false);
  assert.equal(isLocalSongId(null), false);
  assert.equal(isLocalSongId(undefined), false);
});

test("isLocalAudioFile and isLyricsFile detect supported extensions and mime types", () => {
  const mp3 = new File(["abc"], "song.mp3", { type: "audio/mpeg" });
  const flacNoMime = new File(["abc"], "Track.FLAC", { type: "" });
  const lrc = new File(["[00:01.00]Hello"], "Track.lrc", { type: "text/plain" });
  const png = new File(["abc"], "cover.png", { type: "image/png" });

  assert.equal(isLocalAudioFile(mp3), true);
  assert.equal(isLocalAudioFile(flacNoMime), true);
  assert.equal(isLocalAudioFile(lrc), false);
  assert.equal(isLocalAudioFile(png), false);

  assert.equal(isLyricsFile(lrc), true);
  assert.equal(isLyricsFile(mp3), false);
});

test("inferAudioMimeType uses file type or extension fallback", () => {
  assert.equal(inferAudioMimeType({ name: "song.mp3", type: "audio/mpeg" }), "audio/mpeg");
  assert.equal(inferAudioMimeType({ name: "song.flac", type: "" }), "audio/flac");
  assert.equal(inferAudioMimeType({ name: "song.wav", type: "" }), "audio/wav");
});

test("formatBytes formats B, KB, and MB cleanly", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(3 * 1024 * 1024), "3.0 MB");
});

test("baseStem strips extension case-insensitively", () => {
  assert.equal(baseStem("01 - Horizon.MP3"), "01 - horizon");
  assert.equal(baseStem("01 - Horizon.lrc"), "01 - horizon");
});

test("parseAudioFilename extracts track number, artist, and title", () => {
  assert.deepEqual(parseAudioFilename("03 - Miles Davis - So What.flac"), {
    track: 3,
    artist: "Miles Davis",
    title: "So What",
  });
  assert.deepEqual(parseAudioFilename("07. Ambient Drift.wav"), {
    track: 7,
    artist: "Local file",
    title: "Ambient Drift",
  });
  assert.deepEqual(parseAudioFilename("plain_song.ogg"), {
    track: null,
    artist: "Local file",
    title: "plain_song",
  });
});

test("localSongIdForFile produces deterministic local IDs", () => {
  const a = new File(["abc"], "My Song (Live).mp3", { lastModified: 1700000000000 });
  const b = new File(["abc"], "My Song (Live).mp3", { lastModified: 1700000000000 });
  assert.equal(localSongIdForFile(a), localSongIdForFile(b));
  assert.equal(isLocalSongId(localSongIdForFile(a)), true);
});

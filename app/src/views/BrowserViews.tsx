/**
 * The browser card's views: what the page can tell about the device it runs on, read live
 * (resize, rotation, going on or offline, the audio graph starting). Nothing is stored or sent.
 * Tile: browser, OS and screen, with the badges that matter here (touch, OLED, playing here).
 * Full: the details, grouped.
 */
import { type ReactNode, useEffect, useState } from "react";
import { DEVICE } from "../player/device";
import { getAudioContext } from "../player/engine";
import { useOled } from "../player/oled";
import { usePlayerData } from "../workspace";
import { Row, Section } from "./controls";
import { Badge } from "./ui";

interface UaBrand {
  readonly brand: string;
  readonly version: string;
}
interface UaData {
  readonly brands?: readonly UaBrand[];
  readonly mobile?: boolean;
  readonly platform?: string;
}
interface NetworkInfo {
  readonly effectiveType?: string;
  readonly downlink?: number;
  readonly saveData?: boolean;
}
/** The parts of `navigator` not in every browser (Chromium's client hints, memory, connection). */
type Nav = Navigator & {
  readonly userAgentData?: UaData;
  readonly deviceMemory?: number;
  readonly connection?: NetworkInfo;
};

const nav = navigator as Nav;
const media = (query: string): boolean => matchMedia(query).matches;

const UA_NAMES: Readonly<Record<string, string>> = {
  Edg: "Edge",
  OPR: "Opera",
  SamsungBrowser: "Samsung Internet",
  FxiOS: "Firefox",
  CriOS: "Chrome",
};

/** Browser name and major version: the client hints where there are any, else the user agent. */
function browserName(): string {
  const brand = nav.userAgentData?.brands?.find(
    (item) => item.brand !== "" && !/not.?a.?brand|chromium/i.test(item.brand),
  );
  if (brand) return `${brand.brand} ${brand.version}`;
  const ua = navigator.userAgent;
  const engine = /(Edg|OPR|SamsungBrowser|Firefox|FxiOS|CriOS|Chrome)\/(\d+)/.exec(ua);
  if (engine) {
    const [, name = "", version = ""] = engine;
    return `${UA_NAMES[name] ?? name} ${version}`;
  }
  const safari = /Version\/(\d+).*Safari/.exec(ua);
  return safari ? `Safari ${safari[1] ?? ""}` : "Unknown browser";
}

function osName(): string {
  const platform = nav.userAgentData?.platform;
  if (platform) return platform;
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return "iOS";
  if (ua.includes("Android")) return "Android";
  if (ua.includes("Windows")) return "Windows";
  if (ua.includes("Mac OS X")) return "macOS";
  if (ua.includes("Linux")) return "Linux";
  return "Unknown OS";
}

const FORMATS = [
  ["MP3", "audio/mpeg"],
  ["AAC / M4A", 'audio/mp4; codecs="mp4a.40.2"'],
  ["FLAC", "audio/flac"],
  ["Opus", 'audio/ogg; codecs="opus"'],
  ["Vorbis", 'audio/ogg; codecs="vorbis"'],
  ["WAV", "audio/wav"],
] as const;

interface Info {
  readonly browser: string;
  readonly os: string;
  readonly mobile: boolean;
  readonly viewport: string;
  readonly screen: string;
  readonly dpr: number;
  readonly orientation: string;
  readonly touch: boolean;
  readonly hover: boolean;
  readonly dark: boolean;
  readonly reducedMotion: boolean;
  readonly wideGamut: boolean;
  readonly hdr: boolean;
  readonly online: boolean;
  readonly network: string;
  readonly cores: number;
  readonly memory: string;
  readonly language: string;
  readonly secure: boolean;
  readonly audio: string;
  readonly formats: readonly (readonly [name: string, support: string])[];
  readonly features: readonly (readonly [name: string, has: boolean])[];
  readonly userAgent: string;
}

function networkOf(connection: NetworkInfo | undefined): string {
  if (!connection?.effectiveType) return "";
  const parts = [connection.effectiveType];
  if (connection.downlink) parts.push(`${String(connection.downlink)} Mb/s`);
  if (connection.saveData) parts.push("data saver");
  return parts.join(" · ");
}

function audioOf(context: AudioContext | null): string {
  if (!context) return "not started (starts on first play)";
  const parts = [context.state, `${String(context.sampleRate / 1000)} kHz`];
  if (context.baseLatency) parts.push(`${String(Math.round(context.baseLatency * 1000))} ms`);
  return parts.join(" · ");
}

function readInfo(): Info {
  const probe = document.createElement("audio");
  return {
    browser: browserName(),
    os: osName(),
    mobile: nav.userAgentData?.mobile ?? /Mobi|Android|iPhone/.test(navigator.userAgent),
    viewport: `${String(innerWidth)} × ${String(innerHeight)}`,
    screen: `${String(screen.width)} × ${String(screen.height)}`,
    dpr: Math.round(devicePixelRatio * 100) / 100,
    orientation: screen.orientation.type.replace(/-(primary|secondary)$/, ""),
    touch: media("(pointer: coarse)"),
    hover: media("(hover: hover)"),
    dark: media("(prefers-color-scheme: dark)"),
    reducedMotion: media("(prefers-reduced-motion: reduce)"),
    wideGamut: media("(color-gamut: p3)"),
    hdr: media("(dynamic-range: high)"),
    online: navigator.onLine,
    network: networkOf(nav.connection),
    cores: navigator.hardwareConcurrency || 0,
    memory: nav.deviceMemory ? `${String(nav.deviceMemory)} GB or more` : "",
    language: navigator.language,
    secure: isSecureContext,
    audio: audioOf(getAudioContext()),
    formats: FORMATS.map(([name, type]) => [name, probe.canPlayType(type)] as const),
    features: [
      ["Full screen", "requestFullscreen" in document.documentElement],
      ["Media Session (lock-screen controls)", "mediaSession" in navigator],
      ["Screen Wake Lock", "wakeLock" in navigator],
      ["Web Audio", "AudioContext" in window],
    ],
    userAgent: navigator.userAgent,
  };
}

/** The live info: read again on resize, rotation, network change, and every few seconds. */
function useInfo(): Info {
  const [info, setInfo] = useState(readInfo);
  useEffect(() => {
    const read = () => {
      setInfo(readInfo());
    };
    const events = ["resize", "online", "offline", "orientationchange"] as const;
    for (const name of events) window.addEventListener(name, read);
    const timer = window.setInterval(read, 5000);
    return () => {
      for (const name of events) window.removeEventListener(name, read);
      window.clearInterval(timer);
    };
  }, []);
  return info;
}

/** Whether this page is the device the player card plays on. */
function usePlayingHere(): boolean {
  return usePlayerData()?.device === DEVICE;
}

/** Tile: browser and OS, the window, and the badges for touch, OLED and playback. */
export function BrowserThumbnail() {
  const info = useInfo();
  const oled = useOled();
  const here = usePlayingHere();
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-sm">
      <span className="truncate font-medium">
        {info.browser} · {info.os}
      </span>
      <span className="text-xs tabular-nums text-muted-foreground">
        {info.viewport} @ {info.dpr}×{info.online ? "" : " · offline"}
      </span>
      <div className="flex flex-wrap gap-1">
        <Badge tone="neutral">{info.touch ? "touch" : "mouse"}</Badge>
        {oled.on && <Badge tone="info">OLED</Badge>}
        {here && <Badge tone="success">playing here</Badge>}
      </div>
    </div>
  );
}

const yes = (on: boolean) => (on ? "yes" : "no");

function Value({ children }: { children: ReactNode }) {
  return <span className="text-right tabular-nums text-muted-foreground">{children}</span>;
}

/** Full view: everything the page can tell, grouped. */
export function BrowserFull() {
  const info = useInfo();
  const oled = useOled();
  const here = usePlayingHere();
  const [storage, setStorage] = useState("");
  useEffect(() => {
    if (!("storage" in navigator)) return;
    navigator.storage
      .estimate()
      .then(({ usage = 0, quota = 0 }) => {
        const mb = (bytes: number) => `${String(Math.round(bytes / 1048576))} MB`;
        setStorage(`${mb(usage)} of ${mb(quota)}`);
      })
      .catch(() => undefined);
  }, []);
  return (
    <div className="flex w-full flex-col gap-5">
      <Section title="Browser">
        <Row label="Browser">
          <Value>{info.browser}</Value>
        </Row>
        <Row label="System">
          <Value>
            {info.os}
            {info.mobile ? " · mobile" : ""}
          </Value>
        </Row>
        <Row label="Language">
          <Value>{info.language}</Value>
        </Row>
        <Row label="Network">
          <Value>
            {info.online ? "online" : "offline"}
            {info.network ? ` · ${info.network}` : ""}
          </Value>
        </Row>
        <Row label="Secure context" hint="HTTPS: needed for the wake lock and more">
          <Value>{yes(info.secure)}</Value>
        </Row>
        {(info.cores > 0 || info.memory !== "") && (
          <Row label="Hardware">
            <Value>
              {[info.cores > 0 ? `${String(info.cores)} threads` : "", info.memory]
                .filter(Boolean)
                .join(" · ")}
            </Value>
          </Row>
        )}
        {storage && (
          <Row label="Storage used" hint="This site's share of the browser's storage">
            <Value>{storage}</Value>
          </Row>
        )}
      </Section>
      <Section title="Screen">
        <Row label="Window">
          <Value>{info.viewport}</Value>
        </Row>
        <Row label="Screen">
          <Value>
            {info.screen} @ {info.dpr}×{info.orientation ? ` · ${info.orientation}` : ""}
          </Value>
        </Row>
        <Row label="Pointer">
          <Value>
            {info.touch ? "touch" : "mouse or pen"}
            {info.hover ? " · hover" : ""}
          </Value>
        </Row>
        <Row label="Colour" hint="Theme preference, gamut and dynamic range">
          <Value>
            {[info.dark ? "dark" : "light", info.wideGamut ? "P3" : "sRGB", info.hdr ? "HDR" : ""]
              .filter(Boolean)
              .join(" · ")}
          </Value>
        </Row>
        <Row label="Reduced motion">
          <Value>{yes(info.reducedMotion)}</Value>
        </Row>
        <Row label="OLED stage" hint="Set on the Stage card, per device">
          <Value>
            {oled.on ? "on" : "off"} ({oled.pref})
          </Value>
        </Row>
      </Section>
      <Section title="Audio">
        <Row label="Playing on this device">
          <Value>{yes(here)}</Value>
        </Row>
        <Row label="Audio engine">
          <Value>{info.audio}</Value>
        </Row>
        {info.formats.map(([name, support]) => (
          <Row key={name} label={name}>
            <Value>{support === "" ? "no" : support}</Value>
          </Row>
        ))}
      </Section>
      <Section title="Features">
        {info.features.map(([name, has]) => (
          <Row key={name} label={name}>
            <Value>{yes(has)}</Value>
          </Row>
        ))}
        <Row label="Device id" hint="This tab's id as a playback device">
          <Value>{DEVICE.slice(0, 8)}</Value>
        </Row>
      </Section>
      <p className="break-all font-mono text-xs text-muted-foreground">{info.userAgent}</p>
    </div>
  );
}

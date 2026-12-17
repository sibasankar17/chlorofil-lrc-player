/**
 * The sensors card's views: which of this device's sensors the page can reach, and what they
 * report, live. Two families: the orientation and motion events (every phone browser; iOS asks
 * permission on a tap) and the Generic Sensor API (Chromium on Android: accelerometer,
 * gyroscope, orientation, magnetometer, light). Nothing runs until Start, everything stops on
 * Stop or when the view closes; readings are copied out as JSON, never stored or sent.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Play, Square } from "lucide-react";
import { Row, Section } from "./controls";
import { Badge, Button } from "./ui";

type Values = Record<string, number | null>;
type Status = "unsupported" | "idle" | "waiting" | "live" | "silent" | "denied" | "error";

interface Source {
  status: Status;
  values: Values;
  /** Readings since the last rate tick, and the rate they make (per second). */
  count: number;
  rate: number;
  note: string;
}

interface GenericSensor extends EventTarget {
  start: () => void;
  stop: () => void;
  readonly x?: number | null;
  readonly y?: number | null;
  readonly z?: number | null;
  readonly quaternion?: readonly number[] | null;
  readonly illuminance?: number | null;
}
type SensorClass = new (options?: { frequency?: number }) => GenericSensor;
interface PermissionEvent {
  requestPermission?: () => Promise<"granted" | "denied">;
}

/** The Generic Sensor API classes: label, global name, the permission it needs. */
const GENERIC = [
  ["Accelerometer", "Accelerometer", "accelerometer"],
  ["Linear acceleration", "LinearAccelerationSensor", "accelerometer"],
  ["Gravity", "GravitySensor", "accelerometer"],
  ["Gyroscope", "Gyroscope", "gyroscope"],
  ["Relative orientation", "RelativeOrientationSensor", "gyroscope"],
  ["Absolute orientation", "AbsoluteOrientationSensor", "magnetometer"],
  ["Magnetometer", "Magnetometer", "magnetometer"],
  ["Ambient light", "AmbientLightSensor", "ambient-light-sensor"],
] as const;

const PERMISSIONS = ["accelerometer", "gyroscope", "magnetometer", "ambient-light-sensor"];

const has = (name: string): boolean => name in window;
const classOf = (name: string): SensorClass | undefined =>
  (window as unknown as Record<string, SensorClass | undefined>)[name];

/** Every source this browser offers, by key: events first, then the generic sensors. */
function initialSources(): Record<string, Source> {
  const blank = (supported: boolean): Source => ({
    status: supported ? "idle" : "unsupported",
    values: {},
    count: 0,
    rate: 0,
    note: "",
  });
  const sources: Record<string, Source> = {
    orientation: blank(has("DeviceOrientationEvent")),
    motion: blank(has("DeviceMotionEvent")),
  };
  for (const [, name] of GENERIC) sources[name] = blank(has(name));
  return sources;
}

const round = (value: number | null | undefined, digits = 2): number | null =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.round(value * 10 ** digits) / 10 ** digits
    : null;

/** How many of the sensor APIs this browser offers, without starting any. */
function offered(): { count: number; total: number } {
  const names = ["DeviceOrientationEvent", "DeviceMotionEvent", ...GENERIC.map(([, name]) => name)];
  return { count: names.filter(has).length, total: names.length };
}

/** Tile: how many sensor APIs the browser offers. */
export function SensorsThumbnail() {
  const { count, total } = offered();
  const touch = matchMedia("(pointer: coarse)").matches;
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-sm">
      <span className="font-medium">
        {count} of {total} sensor APIs
      </span>
      <span className="text-xs text-muted-foreground">
        {touch ? "Open and Start to read them" : "Best on a phone: open this card there"}
      </span>
    </div>
  );
}

const TONES: Record<Status, "neutral" | "info" | "success" | "warning" | "danger"> = {
  unsupported: "neutral",
  idle: "neutral",
  waiting: "info",
  live: "success",
  silent: "warning",
  denied: "danger",
  error: "danger",
};

const NAMES: Record<Status, string> = {
  unsupported: "not offered",
  idle: "ready",
  waiting: "waiting",
  live: "live",
  silent: "no data",
  denied: "denied",
  error: "error",
};

/** Whether the phone is held still enough to read the level, and where its bubble sits. */
function Level({ beta, gamma }: { beta: number | null; gamma: number | null }) {
  const size = 132;
  const r = size / 2;
  const clamp = (value: number) => Math.max(-1, Math.min(1, value));
  const x = gamma === null ? 0 : clamp(gamma / 45);
  const y = beta === null ? 0 : clamp((beta - 45) / 45); // upright-ish (45°) in the middle
  return (
    <svg
      viewBox={`0 0 ${String(size)} ${String(size)}`}
      className="h-32 w-32 shrink-0 text-muted-foreground"
      role="img"
      aria-label={
        beta === null
          ? "Tilt: no reading"
          : `Tilt: ${String(beta)}° front-back, ${String(gamma)}° sideways`
      }
    >
      <circle cx={r} cy={r} r={r - 2} fill="none" stroke="currentColor" strokeOpacity={0.4} />
      <circle cx={r} cy={r} r={r / 2} fill="none" stroke="currentColor" strokeOpacity={0.25} />
      <line x1={r} y1={4} x2={r} y2={size - 4} stroke="currentColor" strokeOpacity={0.2} />
      <line x1={4} y1={r} x2={size - 4} y2={r} stroke="currentColor" strokeOpacity={0.2} />
      <circle
        cx={r + x * (r - 14)}
        cy={r + y * (r - 14)}
        r={10}
        className="fill-primary transition-[cx,cy] duration-100"
        opacity={beta === null ? 0.25 : 0.9}
      />
    </svg>
  );
}

function ValueGrid({ values }: { values: Values }) {
  const entries = Object.entries(values);
  if (entries.length === 0) return null;
  return (
    <div className="grid grid-cols-3 gap-x-3 gap-y-0.5 pb-1 font-mono text-xs tabular-nums sm:grid-cols-4">
      {entries.map(([name, value]) => (
        <span key={name} className="flex justify-between gap-1">
          <span className="text-muted-foreground">{name}</span>
          <span>{value === null ? "–" : value.toFixed(2)}</span>
        </span>
      ))}
    </div>
  );
}

/** Full view: Start, the level, then every source with its status, rate and values. */
export function SensorsFull() {
  const sources = useRef<Record<string, Source>>(initialSources());
  const [, setTick] = useState(0);
  const [running, setRunning] = useState(false);
  const [permissions, setPermissions] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState(false);
  const stops = useRef<(() => void)[]>([]);

  const update = (key: string, values: Values) => {
    const source = sources.current[key];
    if (!source) return;
    source.values = values;
    source.count += 1;
    source.status = "live";
  };

  // the permissions the generic sensors ask, where the browser can say
  useEffect(() => {
    let live = true;
    for (const name of PERMISSIONS) {
      navigator.permissions
        .query({ name: name as PermissionName })
        .then((status) => {
          if (live) setPermissions((all) => ({ ...all, [name]: status.state }));
        })
        .catch(() => {
          if (live) setPermissions((all) => ({ ...all, [name]: "unknown" }));
        });
    }
    return () => {
      live = false;
    };
  }, []);

  // four times a second: the rates, a sensor that never reported marked silent, a re-render
  useEffect(() => {
    if (!running) return;
    let ticks = 0;
    const timer = window.setInterval(() => {
      ticks += 1;
      for (const source of Object.values(sources.current)) {
        source.rate = Math.round(source.rate * 0.5 + source.count * 4 * 0.5);
        source.count = 0;
        if (source.status === "waiting" && ticks >= 12) source.status = "silent";
      }
      setTick((tick) => tick + 1);
    }, 250);
    return () => {
      window.clearInterval(timer);
    };
  }, [running]);

  const stop = useCallback(() => {
    for (const end of stops.current) end();
    stops.current = [];
    for (const source of Object.values(sources.current)) {
      if (source.status !== "unsupported" && source.status !== "denied") source.status = "idle";
      source.rate = 0;
    }
    setRunning(false);
  }, []);

  useEffect(() => stop, [stop]);

  const start = async () => {
    const all = sources.current;
    // iOS: the events need a permission asked from a tap
    for (const [key, name] of [
      ["orientation", "DeviceOrientationEvent"],
      ["motion", "DeviceMotionEvent"],
    ] as const) {
      const source = all[key];
      if (!source || source.status === "unsupported") continue;
      const ask = (window as unknown as Record<string, PermissionEvent | undefined>)[name]
        ?.requestPermission;
      if (ask) {
        try {
          if ((await ask()) !== "granted") {
            source.status = "denied";
            continue;
          }
        } catch (cause) {
          source.status = "error";
          source.note = cause instanceof Error ? cause.message : "permission failed";
          continue;
        }
      }
      source.status = "waiting";
    }
    if (all["orientation"]?.status === "waiting") {
      const on = (event: DeviceOrientationEvent) => {
        if (event.alpha === null && event.beta === null && event.gamma === null) return;
        update("orientation", {
          alpha: round(event.alpha),
          beta: round(event.beta),
          gamma: round(event.gamma),
          absolute: event.absolute ? 1 : 0,
        });
      };
      window.addEventListener("deviceorientation", on);
      stops.current.push(() => {
        window.removeEventListener("deviceorientation", on);
      });
    }
    if (all["motion"]?.status === "waiting") {
      const on = (event: DeviceMotionEvent) => {
        const a = event.acceleration;
        const g = event.accelerationIncludingGravity;
        const r = event.rotationRate;
        if (!a && !g && !r) return;
        update("motion", {
          ax: round(a?.x),
          ay: round(a?.y),
          az: round(a?.z),
          gx: round(g?.x),
          gy: round(g?.y),
          gz: round(g?.z),
          "rot α": round(r?.alpha),
          "rot β": round(r?.beta),
          "rot γ": round(r?.gamma),
          "ms/ev": round(event.interval, 1),
        });
      };
      window.addEventListener("devicemotion", on);
      stops.current.push(() => {
        window.removeEventListener("devicemotion", on);
      });
    }
    for (const [, name] of GENERIC) {
      const source = all[name];
      const Sensor = classOf(name);
      if (!source || !Sensor || source.status === "unsupported") continue;
      try {
        const sensor = new Sensor({ frequency: 30 });
        sensor.addEventListener("reading", () => {
          if (sensor.quaternion) {
            const [qx, qy, qz, qw] = sensor.quaternion;
            update(name, {
              qx: round(qx, 3),
              qy: round(qy, 3),
              qz: round(qz, 3),
              qw: round(qw, 3),
            });
          } else if (sensor.illuminance !== undefined) {
            update(name, { lux: round(sensor.illuminance, 0) });
          } else {
            update(name, { x: round(sensor.x), y: round(sensor.y), z: round(sensor.z) });
          }
        });
        sensor.addEventListener("error", (event) => {
          const error = (event as Event & { error?: { name?: string; message?: string } }).error;
          source.status = error?.name === "NotAllowedError" ? "denied" : "error";
          source.note = error?.message ?? "";
        });
        source.status = "waiting";
        sensor.start();
        stops.current.push(() => {
          sensor.stop();
        });
      } catch (cause) {
        source.status =
          cause instanceof DOMException && cause.name === "SecurityError" ? "denied" : "error";
        source.note = cause instanceof Error ? cause.message : "could not start";
      }
    }
    setRunning(true);
  };

  const snapshot = () => {
    const out: Record<string, unknown> = {
      at: new Date().toISOString(),
      screen: { angle: screen.orientation.angle, type: screen.orientation.type },
      permissions,
    };
    for (const [key, source] of Object.entries(sources.current)) {
      out[key] = {
        status: source.status,
        rate: source.rate,
        values: source.values,
        note: source.note || undefined,
      };
    }
    return JSON.stringify(out, null, 2);
  };

  const copy = () => {
    navigator.clipboard
      .writeText(snapshot())
      .then(() => {
        setCopied(true);
        window.setTimeout(() => {
          setCopied(false);
        }, 1500);
      })
      .catch(() => undefined);
  };

  const all = sources.current;
  const orientation = all["orientation"]?.values ?? {};
  return (
    <div className="flex w-full flex-col gap-5">
      <div className="flex flex-wrap items-center gap-4">
        <Level beta={orientation["beta"] ?? null} gamma={orientation["gamma"] ?? null} />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            Start reads every sensor this browser offers, about 30 times a second, until Stop. On an
            iPhone the first Start asks for motion access.
          </p>
          <div className="flex flex-wrap gap-2">
            {running ? (
              <Button variant="secondary" onClick={stop}>
                <Square className="h-4 w-4" aria-hidden /> Stop
              </Button>
            ) : (
              <Button
                variant="primary"
                onClick={() => {
                  void start();
                }}
              >
                <Play className="h-4 w-4" aria-hidden /> Start
              </Button>
            )}
            <Button variant="secondary" onClick={copy}>
              <Copy className="h-4 w-4" aria-hidden /> {copied ? "Copied" : "Copy JSON"}
            </Button>
          </div>
        </div>
      </div>
      <Section title="Events">
        {(
          [
            [
              "orientation",
              "Orientation (deviceorientation)",
              "alpha compass, beta front-back, gamma sideways, degrees",
            ],
            ["motion", "Motion (devicemotion)", "acceleration m/s², with gravity, rotation °/s"],
          ] as const
        ).map(([key, label, hint]) => {
          const source = all[key];
          if (!source) return null;
          return (
            <div key={key} className="flex flex-col border-b border-border/50 last:border-b-0">
              <Row label={label} hint={source.note || hint}>
                <SourceState source={source} />
              </Row>
              <ValueGrid values={source.values} />
            </div>
          );
        })}
      </Section>
      <Section title="Generic sensors">
        {GENERIC.map(([label, name]) => {
          const source = all[name];
          if (!source) return null;
          return (
            <div key={name} className="flex flex-col border-b border-border/50 last:border-b-0">
              <Row label={label} hint={source.note || name}>
                <SourceState source={source} />
              </Row>
              <ValueGrid values={source.values} />
            </div>
          );
        })}
      </Section>
      <Section title="Screen and permissions">
        <Row label="Screen orientation">
          <span className="text-sm tabular-nums text-muted-foreground">
            {screen.orientation.type} · {screen.orientation.angle}°
          </span>
        </Row>
        {PERMISSIONS.map((name) => (
          <Row key={name} label={name}>
            <span className="text-sm text-muted-foreground">{permissions[name] ?? "…"}</span>
          </Row>
        ))}
      </Section>
    </div>
  );
}

function SourceState({ source }: { source: Source }) {
  return (
    <span className="flex items-center gap-2">
      {source.status === "live" && (
        <span className="text-xs tabular-nums text-muted-foreground">{source.rate}/s</span>
      )}
      <Badge tone={TONES[source.status]}>{NAMES[source.status]}</Badge>
    </span>
  );
}

/**
 * `sensors`: a test bench for this device's motion and light sensors (orientation and motion
 * events, the Generic Sensor API), to see which exist and what they report before the stage uses
 * them. Its data is empty: sensors run only while the full view is open and started, nothing is
 * stored.
 */
import type { CardTypeDef } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { SensorsFull, SensorsThumbnail } from "../views/SensorViews";
import { SENSORS } from "./names";

export type SensorsData = Readonly<Record<string, never>>;

export const sensorsType: CardTypeDef<SensorsData> = {
  type: SENSORS,
  label: "Sensors",
  icon: { name: "compass" },
  defaultData: () => ({}),
  isValid: (data): data is SensorsData =>
    typeof data === "object" && data !== null && !Array.isArray(data),
  acceptsChildren: false,
  singleton: true,
  controls: { share: "never", copy: "never" },
  display: { number: false, recommendedActions: false },
  tileSpan: { cols: 1, rows: 1 },
  suggestTitle: () => "Sensors",
  summarize: () => ({ text: "This device's motion and light sensors" }),
  describe: () =>
    "A live readout of this device's sensors: orientation, motion, accelerometer, gyroscope, magnetometer, ambient light",
  views: { thumbnail: fromReact(SensorsThumbnail), full: fromReact(SensorsFull) },
};

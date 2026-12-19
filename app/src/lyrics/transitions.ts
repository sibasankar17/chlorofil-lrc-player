/**
 * The lyric transitions: how the words of a line arrive when it becomes the sung line, and how
 * they leave. The fourteen styles of the old LRC Spectrum Player. `enter` and `exit` give Web
 * Animations keyframes for word `k` of the line; `e` is the live energy of the audio (about 0.55
 * quiet to 1.6 loud), so louder passages throw words further. A `timed` style fires each word as
 * it is sung (that many ms ahead) instead of staggering them from the line's start. What a style
 * looks like while a word is sung is CSS (`../lyrics.css`, by `data-style`).
 */
export interface WordMotion {
  readonly kf: Keyframe[];
  readonly duration: number;
  readonly delay?: number;
  readonly easing?: string;
}

export interface Transition {
  readonly name: string;
  readonly timed?: number;
  readonly enter?: (k: number, e: number) => WordMotion;
  readonly exit?: (k: number, e: number) => WordMotion;
}

/** The default easing of a word's motion. */
export const SPRING = "cubic-bezier(.2,.8,.2,1)";

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const em = (value: number) => `${value.toFixed(2)}em`;
const deg = (value: number) => `${value.toFixed(0)}deg`;

export const TRANSITIONS = {
  glide: {
    name: "Glide",
    enter: (k, e) => ({
      kf: [
        { opacity: 0.08, translate: `0 ${em(0.55 * e)}`, scale: "0.96" },
        { offset: 0.65, opacity: 1, translate: `0 ${em(-0.04 * e)}`, scale: "1.01" },
        { opacity: 1, translate: "0 0", scale: "1" },
      ],
      duration: 580,
      delay: k * 28,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    }),
  },
  fall: {
    name: "Falling",
    timed: 240,
    enter: (k, e) => {
      const tilt = (k % 2 ? -9 : 9) * Math.min(1.25, e);
      return {
        kf: [
          {
            opacity: 0,
            translate: `0 ${em(-1.65 * Math.min(1.25, e))}`,
            rotate: deg(tilt),
            scale: "0.92",
          },
          {
            offset: 0.42,
            opacity: 1,
            translate: `0 ${em(0.1 * Math.min(1.2, e))}`,
            rotate: deg(-tilt * 0.22),
            scale: "1.03",
          },
          {
            offset: 0.72,
            opacity: 1,
            translate: `0 ${em(-0.04 * Math.min(1.2, e))}`,
            rotate: deg(tilt * 0.08),
            scale: "0.995",
          },
          { opacity: 1, translate: "0 0", rotate: "0deg", scale: "1" },
        ],
        duration: 680,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      };
    },
    exit: (k, e) => ({
      kf: [
        { opacity: 1, translate: "0 0", rotate: "0deg" },
        {
          opacity: 0,
          translate: `0 ${em(1.15 * Math.min(1.25, e))}`,
          rotate: deg(k % 2 ? 7 : -7),
        },
      ],
      duration: 480,
      delay: k * 24,
      easing: "cubic-bezier(0.4, 0, 1, 1)",
    }),
  },
  cascade: {
    name: "Cascade",
    timed: 200,
    enter: (k, e) => {
      const dx = (k % 2 === 0 ? -0.35 : 0.35) * Math.min(1.2, e);
      return {
        kf: [
          {
            opacity: 0,
            translate: `${em(dx)} ${em(-1.15 * Math.min(1.2, e))}`,
            rotate: deg(k % 2 === 0 ? -6 : 6),
            scale: "0.9",
          },
          {
            offset: 0.58,
            opacity: 1,
            translate: "0 0.05em",
            rotate: deg(k % 2 === 0 ? 1.5 : -1.5),
            scale: "1.02",
          },
          { opacity: 1, translate: "0 0", rotate: "0deg", scale: "1" },
        ],
        duration: 620,
        easing: "cubic-bezier(0.16, 1, 0.3, 1)",
      };
    },
    exit: (k, e) => ({
      kf: [
        { opacity: 1, translate: "0 0" },
        { opacity: 0, translate: `0 ${em(0.85 * Math.min(1.2, e))}` },
      ],
      duration: 420,
      delay: k * 18,
      easing: "cubic-bezier(0.4, 0, 1, 1)",
    }),
  },
  prism: {
    name: "Prism",
    enter: (k, e) => ({
      kf: [
        {
          opacity: 0,
          translate: `0 ${em(0.75 * Math.min(1.2, e))}`,
          clipPath: "inset(0 0 100% 0)",
        },
        {
          offset: 0.65,
          opacity: 1,
          translate: "0 -0.04em",
          clipPath: "inset(0 0 0% 0)",
        },
        {
          opacity: 1,
          translate: "0 0",
          clipPath: "inset(0 0 0% 0)",
        },
      ],
      duration: 620,
      delay: k * 34,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    }),
  },
  rise: {
    name: "Rising",
    timed: 220,
    enter: (_k, e) => ({
      kf: [
        { opacity: 0, translate: `0 ${em(1.2 * Math.min(1.25, e))}`, scale: "0.78" },
        { offset: 0.62, opacity: 1, translate: `0 ${em(-0.08 * Math.min(1.2, e))}`, scale: "1.04" },
        { opacity: 1, translate: "0 0", scale: "1" },
      ],
      duration: 600,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    }),
  },
  pop: {
    name: "Bounce",
    timed: 130,
    enter: (_k, e) => ({
      kf: [
        { opacity: 0, scale: "0.45" },
        { offset: 0.52, opacity: 1, scale: (1 + 0.2 * Math.min(1.2, e)).toFixed(2) },
        { offset: 0.78, opacity: 1, scale: "0.96" },
        { opacity: 1, scale: "1" },
      ],
      duration: 460,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    }),
  },
  eq: {
    name: "Spectrum",
    enter: (k, e) => ({
      kf: [
        { opacity: 0, scale: "1 0.1" },
        { offset: 0.6, opacity: 1, scale: `1 ${(1 + 0.35 * Math.min(1.2, e)).toFixed(2)}` },
        { opacity: 1, scale: "1 1" },
      ],
      duration: 480,
      delay: k * 32,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    }),
  },
  type: { name: "Typewriter" },
  spot: {
    name: "Spotlight",
    enter: (k) => ({
      kf: [
        { opacity: 0, translate: "0 0.18em" },
        { opacity: 1, translate: "0 0" },
      ],
      duration: 360,
      delay: k * 18,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    }),
  },
  wave: {
    name: "Wave",
    enter: (k, e) => ({
      kf: [
        { opacity: 0, translate: `0 ${em(0.42 * Math.min(1.2, e))}` },
        { opacity: 1, translate: "0 0" },
      ],
      duration: 520,
      delay: k * 38,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    }),
  },
  neon: {
    name: "Neon",
    enter: (k) => ({
      kf: [
        { opacity: 0 },
        { offset: 0.25, opacity: 0.92 },
        { offset: 0.4, opacity: 0.35 },
        { offset: 0.68, opacity: 1 },
        { offset: 0.82, opacity: 0.72 },
        { opacity: 1 },
      ],
      duration: 520,
      delay: k * 42,
      easing: "linear",
    }),
  },
  glitch: {
    name: "Glitch",
    enter: (k, e) => ({
      kf: [
        { opacity: 0, translate: `${em(-0.4 * Math.min(1.2, e))} 0` },
        { offset: 0.22, opacity: 1, translate: `${em(0.26 * Math.min(1.2, e))} 0` },
        { offset: 0.45, opacity: 0.5, translate: `${em(-0.14 * Math.min(1.2, e))} 0.06em` },
        { offset: 0.72, opacity: 1, translate: `${em(0.06 * Math.min(1.2, e))} -0.04em` },
        { opacity: 1, translate: "0 0" },
      ],
      duration: 360,
      delay: k * 36,
      easing: "steps(1,end)",
    }),
  },
  flip: {
    name: "Flip",
    enter: (k) => ({
      kf: [
        { opacity: 0, transform: "rotateX(-78deg)" },
        { offset: 0.68, opacity: 1, transform: "rotateX(9deg)" },
        { opacity: 1, transform: "rotateX(0deg)" },
      ],
      duration: 600,
      delay: k * 48,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    }),
  },
  zoom: {
    name: "Zoom",
    enter: (k, e) => ({
      kf: [
        { opacity: 0, scale: (1 + 1.15 * Math.min(1.2, e)).toFixed(2) },
        { offset: 0.75, opacity: 1, scale: "0.985" },
        { opacity: 1, scale: "1" },
      ],
      duration: 540,
      delay: k * 44,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    }),
  },
  scatter: {
    name: "Scatter",
    enter: (k, e) => {
      const m = Math.min(1.2, e);
      return {
        kf: [
          {
            opacity: 0,
            translate: `${em(rnd(-2.2, 2.2) * m)} ${em(rnd(-1.5, 1.5) * m)}`,
            rotate: deg(rnd(-42, 42)),
            scale: "0.55",
          },
          { opacity: 1, translate: "0 0", rotate: "0deg", scale: "1" },
        ],
        duration: 760,
        delay: k * 24,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      };
    },
    exit: (k, e) => {
      const m = Math.min(1.2, e);
      return {
        kf: [
          { opacity: 1, translate: "0 0", rotate: "0deg" },
          {
            opacity: 0,
            translate: `${em(rnd(-1.8, 1.8) * m)} ${em(rnd(-1.2, 1.2) * m)}`,
            rotate: deg(rnd(-28, 28)),
          },
        ],
        duration: 460,
        delay: k * 14,
        easing: "cubic-bezier(0.4, 0, 1, 1)",
      };
    },
  },
  slide: {
    name: "Slide",
    enter: (k, e) => ({
      kf: [
        { opacity: 0, translate: `${em(1.8 * Math.min(1.2, e))} 0`, transform: "skewX(-14deg)" },
        { offset: 0.7, opacity: 1, translate: "-0.06em 0", transform: "skewX(2deg)" },
        { opacity: 1, translate: "0 0", transform: "skewX(0deg)" },
      ],
      duration: 540,
      delay: k * 38,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    }),
    exit: (k, e) => ({
      kf: [
        { opacity: 1, translate: "0 0" },
        { opacity: 0, translate: `${em(-1.6 * Math.min(1.2, e))} 0` },
      ],
      duration: 420,
      delay: k * 22,
      easing: "cubic-bezier(0.4, 0, 1, 1)",
    }),
  },
} as const satisfies Record<string, Transition>;

export type TransitionId = keyof typeof TRANSITIONS;

export const TRANSITION_IDS: readonly string[] = Object.keys(TRANSITIONS);

/** The transition named `id`; Glide for anything else. */
export const transitionOf = (id: string | undefined): { id: TransitionId; style: Transition } => {
  const key = (id !== undefined && id in TRANSITIONS ? id : "glide") as TransitionId;
  return { id: key, style: TRANSITIONS[key] };
};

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
const px = (value: number) => `${value.toFixed(1)}px`;
const deg = (value: number) => `${value.toFixed(0)}deg`;

export const TRANSITIONS = {
  glide: {
    name: "Glide",
    enter: (k, e) => ({
      kf: [
        { opacity: 0.2, translate: `0 ${em(0.45 * e)}`, filter: `blur(${px(7 * e)})` },
        { opacity: 1, translate: "0 0", filter: "blur(0px)" },
      ],
      duration: 560,
      delay: k * 30,
    }),
  },
  fall: {
    name: "Falling",
    timed: 200,
    enter: (k, e) => ({
      kf: [
        {
          opacity: 0,
          translate: `0 ${em(-2.4 * e)}`,
          rotate: deg((k % 2 ? -16 : 16) * e),
          easing: "cubic-bezier(.55,0,1,.7)",
        },
        {
          offset: 0.55,
          opacity: 1,
          translate: `0 ${em(0.14 * e)}`,
          rotate: "0deg",
          easing: "ease-out",
        },
        {
          offset: 0.78,
          opacity: 1,
          translate: `0 ${em(-0.1 * e)}`,
          rotate: "0deg",
          easing: "ease-in",
        },
        { opacity: 1, translate: "0 0", rotate: "0deg" },
      ],
      duration: 620,
      easing: "linear",
    }),
    exit: (k, e) => ({
      kf: [
        { opacity: 1, translate: "0 0", rotate: "0deg" },
        { offset: 0.6, opacity: 0, translate: `0 ${em(1.7 * e)}`, rotate: deg(k % 2 ? 14 : -14) },
        { offset: 0.61, opacity: 0, translate: "0 0", rotate: "0deg" },
        { opacity: 1, translate: "0 0", rotate: "0deg" },
      ],
      duration: 900,
      delay: k * 35,
      easing: "cubic-bezier(.5,0,.9,.6)",
    }),
  },
  rise: {
    name: "Rising",
    timed: 220,
    enter: (_k, e) => ({
      kf: [
        { opacity: 0, translate: `0 ${em(1.7 * e)}`, scale: 0.6 },
        { offset: 0.7, opacity: 1, translate: `0 ${em(-0.14 * e)}`, scale: 1.06 },
        { opacity: 1, translate: "0 0", scale: 1 },
      ],
      duration: 640,
    }),
  },
  pop: {
    name: "Bounce",
    timed: 120,
    enter: (_k, e) => ({
      kf: [
        { opacity: 0, scale: 0 },
        { offset: 0.55, opacity: 1, scale: (1 + 0.3 * e).toFixed(2) },
        { offset: 0.8, opacity: 1, scale: 0.94 },
        { opacity: 1, scale: 1 },
      ],
      duration: 440,
      easing: "ease-out",
    }),
  },
  eq: {
    name: "Spectrum",
    enter: (k, e) => ({
      kf: [
        { opacity: 0, scale: "1 0" },
        { offset: 0.6, opacity: 1, scale: `1 ${(1 + 0.5 * e).toFixed(2)}` },
        { opacity: 1, scale: "1 1" },
      ],
      duration: 460,
      delay: k * 35,
      easing: "ease-out",
    }),
  },
  type: { name: "Typewriter" },
  spot: {
    name: "Spotlight",
    enter: (k) => ({ kf: [{ opacity: 0 }, { opacity: 1 }], duration: 300, delay: k * 15 }),
  },
  wave: {
    name: "Wave",
    enter: (k, e) => ({
      kf: [
        { opacity: 0, filter: `blur(${px(5 * e)})` },
        { opacity: 1, filter: "blur(0px)" },
      ],
      duration: 500,
      delay: k * 40,
    }),
  },
  neon: {
    name: "Neon",
    enter: (k) => ({
      kf: [
        { opacity: 0 },
        { offset: 0.3, opacity: 0.9 },
        { offset: 0.45, opacity: 0.2 },
        { offset: 0.7, opacity: 1 },
        { offset: 0.8, opacity: 0.5 },
        { opacity: 1 },
      ],
      duration: 520,
      delay: k * 45,
      easing: "linear",
    }),
  },
  glitch: {
    name: "Glitch",
    enter: (k, e) => ({
      kf: [
        { opacity: 0, translate: `${em(-0.5 * e)} 0`, filter: "blur(2px)" },
        { offset: 0.2, opacity: 1, translate: `${em(0.35 * e)} 0`, filter: "blur(0px)" },
        { offset: 0.4, opacity: 0.35, translate: `${em(-0.18 * e)} .1em` },
        { offset: 0.6, opacity: 1, translate: `${em(0.1 * e)} -.06em` },
        { offset: 0.8, opacity: 0.7, translate: "-.05em 0" },
        { opacity: 1, translate: "0 0" },
      ],
      duration: 380,
      delay: k * 45,
      easing: "steps(1,end)",
    }),
  },
  flip: {
    name: "Flip",
    enter: (k) => ({
      kf: [
        { opacity: 0, transform: "rotateX(-95deg)" },
        { offset: 0.7, opacity: 1, transform: "rotateX(12deg)" },
        { opacity: 1, transform: "rotateX(0deg)" },
      ],
      duration: 620,
      delay: k * 60,
      easing: "ease-out",
    }),
  },
  zoom: {
    name: "Zoom",
    enter: (k, e) => ({
      kf: [
        { opacity: 0, scale: (1 + 1.8 * e).toFixed(2), filter: `blur(${px(12 * e)})` },
        { opacity: 1, scale: 1, filter: "blur(0px)" },
      ],
      duration: 520,
      delay: k * 55,
    }),
  },
  scatter: {
    name: "Scatter",
    enter: (k, e) => ({
      kf: [
        {
          opacity: 0,
          translate: `${em(rnd(-3, 3) * e)} ${em(rnd(-2.2, 2.2) * e)}`,
          rotate: deg(rnd(-70, 70)),
          scale: 0.4,
        },
        { opacity: 1, translate: "0 0", rotate: "0deg", scale: 1 },
      ],
      duration: 820,
      delay: k * 25,
    }),
    exit: (k, e) => ({
      kf: [
        { opacity: 1, translate: "0 0", rotate: "0deg" },
        {
          offset: 0.6,
          opacity: 0,
          translate: `${em(rnd(-2.5, 2.5) * e)} ${em(rnd(-1.8, 1.8) * e)}`,
          rotate: deg(rnd(-50, 50)),
        },
        { offset: 0.61, opacity: 0, translate: "0 0", rotate: "0deg" },
        { opacity: 1, translate: "0 0", rotate: "0deg" },
      ],
      duration: 900,
      delay: k * 15,
      easing: "ease-in",
    }),
  },
  slide: {
    name: "Slide",
    enter: (k, e) => ({
      kf: [
        { opacity: 0, translate: `${em(2.6 * e)} 0`, transform: "skewX(-20deg)" },
        { opacity: 1, translate: "0 0", transform: "skewX(0deg)" },
      ],
      duration: 520,
      delay: k * 50,
    }),
    exit: (k, e) => ({
      kf: [
        { opacity: 1, translate: "0 0" },
        { offset: 0.6, opacity: 0, translate: `${em(-2.2 * e)} 0` },
        { offset: 0.61, opacity: 0, translate: "0 0" },
        { opacity: 1, translate: "0 0" },
      ],
      duration: 800,
      delay: k * 30,
      easing: "ease-in",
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

import type { Page } from "@playwright/test";

export interface PhoneOptions {
  /** Without one, no receiver is connected. */
  receiver?: boolean;
  /** Without one, no Apple TV is paired. */
  appleTV?: boolean;
  /** How much faster than in reality the signals play. */
  speed?: number;
}

/**
 * Stands in for the iPhone app in browser tests: an Apple TV, a receiver with thirteen loudspeakers
 * and a microphone in a simulated room of 4 × 6 × 2.5 m. The signals are those of StimulusFile.swift.
 */
export const phone = (page: Page, options: PhoneOptions = {}) =>
  page.addInitScript(install, {
    receiver: true,
    appleTV: true,
    speed: 4,
    ...options,
  });

/** Runs inside the page, so it can use nothing from this module. */
function install(options: Required<PhoneOptions>) {
  const RATE = 48000,
    C = 343.42,
    PERIOD = 32768;
  type Point = [number, number, number];
  const room = { width: 4, height: 2.5, depth: 6 },
    seat: Point = [0, 1.2, 0];
  const places: Record<string, Point> = {
    FL: [-1.3, 1.2, -2],
    FR: [1.3, 1.2, -2],
    C: [0, 0.7, -2],
    LFE: [-1.5, 0.3, -2],
    SL: [-1.8, 1.2, 0.5],
    SR: [1.8, 1.2, 0.5],
    SBL: [-1.3, 1.2, 2],
    SBR: [1.3, 1.2, 2],
    TFL: [-1.3, 2.4, -1.6],
    TFR: [1.3, 2.4, -1.6],
    TRL: [-1.3, 2.4, 1.6],
    TRR: [1.3, 2.4, 1.6],
  };
  const names: Record<string, string> = {
    LFE: "SW",
    TFL: "FHL",
    TFR: "FHR",
    TRL: "RHL",
    TRR: "RHR",
  };
  const setting = (distance: number, level: number, crossover?: number) => ({
    distance,
    level,
    crossover,
  });
  // As someone may have entered them by hand: roughly right, and one of them plainly wrong.
  const setup = {
    speakers: {
      FL: setting(2.4, 0, 80),
      FR: setting(2.4, 0, 80),
      C: setting(2.1, 1.5, 80),
      SW: setting(3.2, -2),
      SL: setting(1.9, 0, 80),
      SR: setting(2.9, 0, 80),
      SBL: setting(2.4, 0, 80),
      SBR: setting(2.4, 0, 80),
      FHL: setting(2.4, 0, 120),
      FHR: setting(2.4, 0, 120),
      TML: setting(1.8, 0, 120),
      TMR: setting(1.8, 0, 120),
      RHL: setting(2.4, 0, 120),
      RHR: setting(2.4, 0, 120),
    } as Record<string, ReturnType<typeof setting>>,
    settings: { "Audyssey MultEQ": "オフ", "Dynamic EQ": "オフ", DRC: "オフ" },
  };

  /** In place, for lengths that are powers of two. */
  function fft(re: Float64Array, im: Float64Array, inverse = false) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2,
        step = ((inverse ? 2 : -2) * Math.PI) / size;
      const cos = Float64Array.from({ length: half }, (_, k) =>
          Math.cos(step * k)
        ),
        sin = Float64Array.from({ length: half }, (_, k) => Math.sin(step * k));
      for (let start = 0; start < n; start += size)
        for (let k = 0; k < half; k++) {
          const a = start + k,
            b = a + half;
          const x = re[b] * cos[k] - im[b] * sin[k],
            y = re[b] * sin[k] + im[b] * cos[k];
          re[b] = re[a] - x;
          im[b] = im[a] - y;
          re[a] += x;
          im[a] += y;
        }
    }
    if (inverse)
      for (let i = 0; i < n; i++) {
        re[i] /= n;
        im[i] /= n;
      }
  }
  let seed = 1;
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 1073741824 - 1;
  };

  const distance = (a: Point, b: Point) =>
    Math.hypot(...a.map((x, i) => x - b[i]));
  /** What the receiver adds, so that all loudspeakers seem equally far away. */
  const hold = (speaker: string) => {
    const farthest = Math.max(
      ...Object.values(setup.speakers).map((s) => s.distance)
    );
    return (farthest - setup.speakers[names[speaker] ?? speaker].distance) / C;
  };
  const trim = (speaker: string) =>
    10 ** (setup.speakers[names[speaker] ?? speaker].level / 20);

  /** Direct sound, one reflection from each surface, three room modes and a tail that fades by 60 dB in 0.35 s. */
  function impulse(speaker: string) {
    // The same room every time.
    seed = 1 + Object.keys(places).indexOf(speaker);
    const ir = new Float64Array(RATE * 0.8),
      from = places[speaker],
      sub = speaker === "LFE",
      base = 0.004 + hold(speaker);
    const add = (seconds: number, gain: number) => {
      // A short bell keeps the arrival between two samples.
      const at = seconds * RATE;
      for (let i = Math.floor(at) - 8; i <= at + 8; i++) {
        const x = i - at;
        ir[i] +=
          gain *
          (Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) *
          Math.cos((Math.PI * x) / 18) ** 2;
      }
    };
    const near = distance(from, seat),
      loud = (sub ? 3.2 : 1) * trim(speaker);
    add(base + near / C, loud / near);
    const planes: [axis: 0 | 1 | 2, at: number, gain: number][] = [
      [0, -room.width / 2, 0.6],
      [0, room.width / 2, 0.55],
      [2, -room.depth / 2, 0.5],
      [2, room.depth / 2, 0.45],
      [1, 0, 0.35],
      [1, room.height, 0.6],
    ];
    for (const [axis, plane, gain] of planes) {
      const image = [...from] as Point;
      image[axis] = 2 * plane - from[axis];
      const far = distance(image, seat);
      add(base + far / C, (gain * loud) / far);
    }
    const start = Math.round((base + near / C) * RATE);
    for (let i = start; i < ir.length; i++) {
      const t = (i - start) / RATE;
      for (const [hz, gain, t60] of [
        [28.6, 0.00035, 0.9],
        [42.9, 0.0006, 0.7],
        [68.7, 0.0003, 0.5],
      ])
        ir[i] +=
          loud * gain * 10 ** ((-3 * t) / t60) * Math.sin(2 * Math.PI * hz * t);
      if (t > 0.012) ir[i] += loud * 0.018 * random() * 10 ** ((-3 * t) / 0.35);
    }
    return ir;
  }

  interface Request {
    speaker: string;
    format: string;
    signal: "sweep" | "noise";
    reference?: string;
    sweep: {
      sweepSeconds?: number;
      startHz: number;
      endHz: number;
      amplitudeDBFS: number;
    };
  }
  /** What the microphone hears of a sweep file. */
  function heardSweep({ speaker, reference = speaker, sweep }: Request) {
    const seconds = sweep.sweepSeconds ?? 10,
      level = 10 ** (sweep.amplitudeDBFS / 20),
      count = RATE * seconds,
      ratio = Math.log(sweep.endHz / sweep.startHz);
    const marker = Float64Array.from({ length: RATE * 0.08 }, (_, i) => {
      const t = i / RATE;
      return (
        level *
        Math.sin(2 * Math.PI * (2000 * t + (6000 * t * t) / 0.16)) *
        Math.sin((Math.PI * i) / (RATE * 0.08 - 1)) ** 2
      );
    });
    const first = RATE * 3,
      start = first + marker.length + RATE * 0.5,
      last = start + count + RATE * 3,
      total = last + marker.length + RATE * 2.5;
    const n = 2 ** Math.ceil(Math.log2(total + RATE));
    const out = [new Float64Array(n), new Float64Array(n)];
    const play = (channel: string, fill: (to: Float64Array) => void) => {
      const [a, b, x, y] = [0, 0, 0, 0].map(() => new Float64Array(n));
      fill(a);
      x.set(impulse(channel));
      fft(a, b);
      fft(x, y);
      for (let i = 0; i < n; i++) {
        out[0][i] += a[i] * x[i] - b[i] * y[i];
        out[1][i] += a[i] * y[i] + b[i] * x[i];
      }
    };
    play(speaker, (to) => {
      for (let i = 0; i < count; i++) {
        const t = i / RATE,
          edge = Math.min(1, Math.min(i, count - 1 - i) / (RATE * 0.02));
        const wave = Math.sin(
          ((2 * Math.PI * sweep.startHz * seconds) / ratio) *
            (Math.exp((t * ratio) / seconds) - 1)
        );
        // The loudspeaker adds one percent of second harmonic.
        to[start + i] =
          level *
          (wave + 0.02 * wave * wave) *
          0.5 *
          (1 - Math.cos(Math.PI * edge));
      }
    });
    play(reference, (to) => {
      to.set(marker, first);
      to.set(marker, last);
    });
    fft(out[0], out[1], true);
    return Float32Array.from(
      out[0].subarray(0, total),
      (x) => x + 2e-5 * random()
    );
  }
  /** One period of the noise. Bass management splits it between the loudspeaker and the subwoofer. */
  function heardNoise({ speaker, sweep }: Request) {
    const re = new Float64Array(PERIOD),
      im = new Float64Array(PERIOD),
      crossover = setup.speakers[names[speaker] ?? speaker].crossover ?? 0;
    const level = 10 ** (sweep.amplitudeDBFS / 20);
    let power = 0;
    for (let k = 1; k < PERIOD / 2; k++) {
      const hz = (k * RATE) / PERIOD;
      if (hz < sweep.startHz || hz > sweep.endHz) continue;
      const size = 1 / Math.sqrt(k),
        phase = Math.PI * random();
      power += 2 * size * size;
      const low = 1 / (1 + (hz / (crossover || 1)) ** 4);
      const parts: [channel: string, share: number][] = [
        [speaker, crossover ? 1 - low : 1],
        ["LFE", crossover ? low : 0],
      ];
      for (const [channel, share] of parts) {
        const near = distance(places[channel], seat),
          turn =
            phase -
            2 *
              Math.PI *
              hz *
              (near / C + hold(channel) + (channel === "LFE" ? 0.004 : 0)),
          gain = (size * share * trim(channel)) / near;
        re[k] += gain * Math.cos(turn);
        im[k] += gain * Math.sin(turn);
      }
      re[PERIOD - k] = re[k];
      im[PERIOD - k] = -im[k];
    }
    fft(re, im, true);
    const gain = (level * PERIOD) / Math.sqrt(power);
    return Float32Array.from(re, (x) => x * gain + 2e-5 * random());
  }

  const signals = new Map<string, Request>();
  let current: { request: Request; heard: Float32Array; from: number } | null =
      null,
    prepared: Request | null = null,
    microphone: { read: number } | null = null;
  const now = () => (performance.now() / 1000) * options.speed;
  const encode = (samples: Float32Array) => {
    const bytes = new Uint8Array(samples.buffer);
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768)
      text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  };
  const endpoint = {
    id: "tv",
    name: "ホームシアター",
    kind: "tv",
    paired: true,
    online: true,
  };
  const log: { op: string; body: unknown }[] = [];
  Object.assign(window, { phoneLog: log });

  // biome-ignore lint/suspicious/noExplicitAny: every operation has its own arguments
  const operations: Record<string, (body: any) => unknown> = {
    "link.endpoints": () => (options.appleTV ? [endpoint] : []),
    "mic.inputs": () => [
      { id: "ur12", name: "Steinberg UR12", kind: "usb", channels: 2 },
      {
        id: "iphone",
        name: "iPhoneのマイク（下）",
        kind: "builtin",
        channels: 1,
      },
    ],
    "mic.start": ({ input }) => {
      microphone = { read: now() };
      return {
        name: input === "iphone" ? "iPhoneのマイク（下）" : "Steinberg UR12",
        kind: input === "iphone" ? "builtin" : "usb",
        channels: input === "iphone" ? 1 : 2,
        sampleRate: RATE,
      };
    },
    "mic.read": () => {
      if (!microphone) throw new Error("録音していません");
      const from = Math.round(microphone.read * RATE),
        to = Math.round(now() * RATE);
      microphone.read = to / RATE;
      const samples = new Float32Array(to - from);
      for (let i = 0; i < samples.length; i++) {
        const at = current ? from + i - Math.round(current.from * RATE) : -1;
        samples[i] =
          current && at >= 0
            ? (current.heard[
                current.request.signal === "noise" ? at % PERIOD : at
              ] ?? 2e-5 * random())
            : 2e-5 * random();
      }
      return { samples: encode(samples) };
    },
    "mic.stop": () => {
      microphone = null;
      return true;
    },
    "stimulus.list": () => [],
    "stimulus.make": (request: Request) => {
      const id = `signal-${signals.size}`;
      signals.set(id, request);
      return { id };
    },
    "stimulus.push": () => true,
    "link.request": ({ op, body }) => {
      if (op === "prepare") {
        prepared = signals.get(body.asset) ?? null;
        return {
          ready: true,
          duration:
            ((prepared?.sweep.sweepSeconds ?? 10) + 9.16) / options.speed,
          atmosCarrier: false,
          output: { name: "AVR", hdmi: true, channels: 8, sampleRate: RATE },
        };
      }
      if (op === "start" && prepared) {
        current = {
          request: prepared,
          heard:
            prepared.signal === "noise"
              ? heardNoise(prepared)
              : heardSweep(prepared),
          from: 0,
        };
        // Making the sound took a while; what was recorded meanwhile is of no interest.
        current.from = now();
        if (microphone) microphone.read = now();
        return { playing: true };
      }
      if (op === "stop") current = null;
      return {};
    },
    "avr.playing": () => {
      if (!options.receiver) return null;
      const atmos = current?.request.format === "dolbyAtmos";
      return {
        on: true,
        muted: false,
        volume: -20,
        source: "Apple TV",
        soundMode: atmos ? "Dolby Atmos" : "Direct",
        format: !current ? "Unknown" : atmos ? "Dolby Atmos" : "PCM",
        sampleRate: current ? "48 kHz" : undefined,
        speakers: [],
      };
    },
    "avr.setup": () => {
      if (!options.receiver) throw new Error("AVアンプに接続していません");
      return structuredClone(setup);
    },
    "avr.apply": ({ distances = {}, levels = {} }) => {
      for (const [name, distance] of Object.entries<number>(distances))
        setup.speakers[name].distance = distance;
      for (const [name, level] of Object.entries<number>(levels))
        setup.speakers[name].level = level;
      if (current?.request.signal === "noise")
        current.heard = heardNoise(current.request);
      return true;
    },
  };
  Object.assign(window, {
    webkit: {
      messageHandlers: {
        acousticLab: {
          postMessage: async (message: { op: string; body: unknown }) => {
            const operation = operations[message.op];
            if (!operation) throw new Error(`Unknown: ${message.op}`);
            if (message.op !== "mic.read") log.push(structuredClone(message));
            return operation(message.body);
          },
        },
      },
    },
  });
}

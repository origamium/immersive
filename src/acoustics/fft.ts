export type Samples = Float32Array | Float64Array;
export interface Spectrum {
  real: Float64Array;
  imaginary: Float64Array;
}

export function fftSize(length: number) {
  let n = 1;
  while (n < length) n *= 2;
  return n;
}

/** Complex radix-2 FFT: forward unscaled, inverse scaled by 1/N. */
export function transform(
  real: Float64Array,
  imaginary: Float64Array,
  inverse = false
) {
  const n = real.length;
  if (imaginary.length !== n || n < 1 || n & (n - 1))
    throw new Error("Invalid FFT size");
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const re = real[i],
        im = imaginary[i];
      real[i] = real[j];
      imaginary[i] = imaginary[j];
      real[j] = re;
      imaginary[j] = im;
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / size;
    const stepR = Math.cos(angle),
      stepI = Math.sin(angle),
      half = size / 2;
    for (let start = 0; start < n; start += size) {
      let wr = 1,
        wi = 0;
      for (let j = 0; j < half; j++) {
        const a = start + j,
          b = a + half;
        const tr = wr * real[b] - wi * imaginary[b],
          ti = wr * imaginary[b] + wi * real[b];
        real[b] = real[a] - tr;
        imaginary[b] = imaginary[a] - ti;
        real[a] += tr;
        imaginary[a] += ti;
        const next = wr * stepR - wi * stepI;
        wi = wr * stepI + wi * stepR;
        wr = next;
      }
    }
  }
  if (inverse)
    for (let i = 0; i < n; i++) {
      real[i] /= n;
      imaginary[i] /= n;
    }
}

export function fft(samples: Samples, count = samples.length): Spectrum {
  const real = new Float64Array(fftSize(Math.max(samples.length, count))),
    imaginary = new Float64Array(real.length);
  real.set(samples);
  transform(real, imaginary);
  return { real, imaginary };
}

export function convolve(a: Samples, b: Samples): Float64Array {
  const n = fftSize(a.length + b.length - 1),
    x = fft(a, n),
    y = fft(b, n);
  for (let i = 0; i < n; i++) {
    const re = x.real[i] * y.real[i] - x.imaginary[i] * y.imaginary[i];
    x.imaginary[i] = x.real[i] * y.imaginary[i] + x.imaginary[i] * y.real[i];
    x.real[i] = re;
  }
  transform(x.real, x.imaginary, true);
  return x.real.subarray(0, a.length + b.length - 1);
}

export interface DeterministicRandom {
  nextUint32(): number;
  nextFloat(): number;
  getState(): readonly [number, number, number, number];
  setState(state: readonly [number, number, number, number]): void;
}

const rotateLeft = (value: number, bits: number): number =>
  ((value << bits) | (value >>> (32 - bits))) >>> 0;

const splitMix = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x9e3779b9) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 16), 0x21f0aaad);
    value = Math.imul(value ^ (value >>> 15), 0x735a2d97);
    return (value ^ (value >>> 15)) >>> 0;
  };
};

export const createDeterministicRandom = (
  seed: number,
): DeterministicRandom => {
  const generateSeed = splitMix(seed);
  let a = generateSeed();
  let b = generateSeed();
  let c = generateSeed();
  let d = generateSeed();

  const nextUint32 = (): number => {
    const result = Math.imul(rotateLeft(Math.imul(b, 5) >>> 0, 7), 9) >>> 0;
    const temporary = (b << 9) >>> 0;
    c ^= a;
    d ^= b;
    b ^= c;
    a ^= d;
    c ^= temporary;
    d = rotateLeft(d, 11);
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    return result;
  };

  return {
    nextUint32,
    nextFloat: (): number => nextUint32() / 0x1_0000_0000,
    getState: () => [a, b, c, d],
    setState: (state): void => {
      [a, b, c, d] = state.map((value) => value >>> 0) as [
        number,
        number,
        number,
        number,
      ];
      if ((a | b | c | d) === 0) {
        throw new Error("The PRNG state cannot contain only zeroes.");
      }
    },
  };
};

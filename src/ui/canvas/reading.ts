/**
 * A value as a Value tile shows it: three decimals below 10, two below 100, one below
 * 1000 and none below a million, so that the figures stand still while a value moves
 * within its range; beyond that in powers of ten. A value that rounds to zero has no sign.
 */
export function reading(value: number): string {
  const size = Math.abs(value);
  if (size >= 1e6) return value.toExponential(2);
  const decimals = size < 10 ? 3 : size < 100 ? 2 : size < 1000 ? 1 : 0;
  const text = value.toFixed(decimals);
  return Number(text) === 0 ? (0).toFixed(decimals) : text;
}

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/**
 * A pitch as a Pitch tile shows it: the nearest note, named as the Quantizer names its
 * roots, in octaves from C4 at 60 (middle C), and the cents it is off that note, when any.
 */
export function noteReading(pitch: number): string {
  const note = Math.round(pitch);
  const cents = Math.round((pitch - note) * 100);
  const name = `${NAMES[((note % 12) + 12) % 12]}${Math.floor(note / 12) - 1}`;
  return cents === 0 ? name : `${name} ${cents > 0 ? "+" : "-"}${Math.abs(cents)}`;
}

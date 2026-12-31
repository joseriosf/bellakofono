// Ritmo simulado para el ecualizador. No lee el audio: la web no lo recibe.

export const DEFAULT_BPM = 110;
const MAX_GAP = 2000; // una pausa más larga empieza una cuenta nueva

export function addTap(taps, time) {
  const last = taps.at(-1);
  if (last === undefined || time - last > MAX_GAP) return [time];
  return [...taps, time].slice(-6);
}

// BPM según los toques, o null si todavía no hay suficientes.
export function tempo(taps) {
  if (taps.length < 3) return null;
  const average = (taps.at(-1) - taps[0]) / (taps.length - 1);
  return Math.round(Math.min(200, Math.max(60, 60000 / average)));
}

// Altura (0 a 1) de cada barra en el pulso `beats` (1 = un golpe).
export function levelsAt(beats, count, noise = Math.random) {
  const whole = Math.floor(beats);
  const kick = Math.exp(-4 * (beats - whole));
  const snare = ((whole % 4) + 4) % 2 === 1 ? kick : 0;
  const hat = Math.exp(-5 * ((beats * 2) - Math.floor(beats * 2)));
  return Array.from({ length: count }, (_, i) => {
    const x = i / (count - 1);
    const level = x < 0.34 ? 0.15 + 0.85 * kick * (1 - x)
      : x < 0.67 ? 0.2 + 0.6 * snare + 0.12 * kick
      : 0.12 + 0.45 * hat;
    return Math.min(1, level * (0.85 + 0.3 * noise()));
  });
}

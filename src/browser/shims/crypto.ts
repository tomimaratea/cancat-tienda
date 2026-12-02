// Reemplazo mínimo de node:crypto para la demo en el navegador.
export function randomUUID(): string {
  return crypto.randomUUID();
}
export function randomBytes(n: number) {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return Object.assign(b, {
    toString(enc?: string) {
      if (enc !== 'base64url') throw new Error('codificación no soportada');
      return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
  });
}
// El panel de administración del navegador no usa autenticación (la demo es privada).
export function createHash(): never {
  throw new Error('createHash no disponible en la demo del navegador');
}
export function timingSafeEqual(): never {
  throw new Error('timingSafeEqual no disponible en la demo del navegador');
}
// Entero uniforme en [min, max) con rechazo para evitar sesgo de módulo.
export function randomInt(min: number, max: number): number {
  const range = max - min;
  const limit = Math.floor(0x100000000 / range) * range;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return min + (buf[0] % range);
}

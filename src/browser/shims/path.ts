export const dirname = (p: string) => p.split('/').slice(0, -1).join('/') || '/';
export const join = (...p: string[]) => p.join('/');
export const fileURLToPath = (u: string) => u.replace('file://', '');

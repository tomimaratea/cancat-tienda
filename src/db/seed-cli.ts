import { makeCtx } from '../context.js';
import { openDb } from './index.js';
import { seedDemo } from './seed.js';

const ctx = makeCtx(openDb(process.env.DB_PATH ?? './data/cancat.sqlite'));
console.log(seedDemo(ctx) ? 'Datos de demostración cargados.' : 'La base ya tenía comercios; no se cargó nada.');

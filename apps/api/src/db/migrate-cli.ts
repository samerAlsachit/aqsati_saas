import { migrate } from './migrate.js';

const url = process.env.DATABASE_OWNER_URL;
if (!url) throw new Error('DATABASE_OWNER_URL is required');
const applied = await migrate(url);
console.log(applied.length ? `applied: ${applied.join(', ')}` : 'nothing to apply');

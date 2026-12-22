import './crash-clock.js';
import { pathToFileURL } from 'node:url';

const [entry] = process.argv.splice(2, 1);
process.argv[1] = entry!;
await import(pathToFileURL(entry!).href);

// The preset of Fly.io: import it once in the entry module (`import '@leyyo/platform/fly';`).
// Its values and their source are in the entry `fly` of platformCatalog.
import './leyyo/guard.ts';
import { presetMarks } from './preset-marks.ts';

presetMarks.apply('fly');

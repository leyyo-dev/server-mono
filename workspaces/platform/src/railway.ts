// The preset of Railway: import it once in the entry module (`import '@leyyo/platform/railway';`).
// Its values and their source are in the entry `railway` of platformCatalog.
import './leyyo/guard.ts';
import { presetMarks } from './preset-marks.ts';

presetMarks.apply('railway');

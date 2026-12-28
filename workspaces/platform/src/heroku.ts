// The preset of Heroku: import it once in the entry module (`import '@leyyo/platform/heroku';`).
// Its values and their source are in the entry `heroku` of platformCatalog.
import './leyyo/guard.ts';
import { presetMarks } from './preset-marks.ts';

presetMarks.apply('heroku');

// The preset of Render: import it once in the entry module (`import '@leyyo/platform/render';`).
// Its values and their source are in the entry `render` of platformCatalog.
import './leyyo/guard.ts';
import { presetMarks } from './preset-marks.ts';

presetMarks.apply('render');

import {copyFile,cp,mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const require=createRequire(import.meta.url);
const source=dirname(require.resolve('pdfjs-dist/package.json'));
const target=fileURLToPath(new URL('../public/careers-assets/pdfjs/',import.meta.url));
await mkdir(target,{recursive:true});
await Promise.all([
 copyFile(join(source,'build','pdf.worker.min.mjs'),join(target,'pdf.worker.min.mjs')),
 copyFile(join(source,'LICENSE'),join(target,'LICENSE')),
 cp(join(source,'cmaps'),join(target,'cmaps'),{recursive:true}),
 cp(join(source,'standard_fonts'),join(target,'standard_fonts'),{recursive:true}),
]);

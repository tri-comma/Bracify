// Signing (Issue #116): after the package is put together, before the zip.
//
// There is no certificate yet. On macOS the whole app gets an ad-hoc signature, because Apple silicon does not start
// code whose signature is broken, and packaging changes the app. Windows is left unsigned.
// With certificates: use osxSign (Developer ID, hardened runtime, continueOnError: false), osxNotarize and windowsSign
// of @electron/packager. Keep the secrets in a GitHub environment that only the build job of a tag can read.
import path from 'node:path';
import { APP_NAME, run } from './common.mjs';

export const verifySignature = (app) => run('codesign', ['--verify', '--deep', '--strict', app]);

export function sign(folder, target) {
    if (target.platform !== 'darwin') return;
    const app = path.join(folder, `${APP_NAME}.app`);
    run('codesign', ['--force', '--deep', '--sign', '-', app]);
    verifySignature(app);
}

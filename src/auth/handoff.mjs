// Two-phase VM handoff: send the package over SSH, wait for the VM to confirm it imported THIS package,
// and only then delete the local tokens. Any failure (SSH refused, import error, no confirmation) keeps them.
import { spawn } from 'node:child_process';
import * as siwc from './siwc.mjs';

export const MARK = 'MMB_IMPORT_OK';

/** Remote command run on the VM. `as`: run import as that user (needs sudo there); `dir`: checkout on the VM. */
export function remoteCommand({ as, dir = '~/my-morning-brief' } = {}) {
  const inner = `cd ${dir} && node src/cli.mjs import`;
  return as ? `sudo -u ${as} -H bash -lc '${inner}'` : `bash -lc '${inner}'`;
}

/** CLI flags → options (the flag may be the first argument). */
export function handoffOptions(args) {
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  return { to: opt('--to'), as: opt('--as'), dir: opt('--dir'), key: opt('--key') };
}

/** ssh: program to run (tests pass a fake); sshArgs: extra args such as ['-i', keyPath]. */
export async function handoff({ to, as, dir, key, ssh = 'ssh', sshArgs = [], label = 'owner', log = console.error } = {}) {
  if (!to) throw new Error('handoff needs --to user@host');
  const pkg = siwc.packageSession(label), fp = siwc.packageFingerprint(pkg);
  const args = [...(key ? ['-i', key] : []), ...sshArgs, to, remoteCommand({ as, dir })];
  const { code, out, err } = await new Promise((resolve) => {
    const p = spawn(ssh, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.stdin.on('error', () => {}); // the far side may close early (e.g. SSH refused): that is a failure, not a crash
    p.on('error', (e) => resolve({ code: -1, out, err: err + String(e.message) }));
    p.on('close', (code) => resolve({ code, out, err }));
    p.stdin.end(pkg + '\n');
  });
  if (code === 0 && out.includes(`${MARK} ${fp}`)) {
    siwc.forgetLocalTokens(label);
    log(`Handoff confirmed by ${to}; tokens on this computer were deleted.`);
    return { ok: true };
  }
  const why = (err.trim().split('\n').pop() || out.trim().split('\n').pop() || `exit ${code}`).slice(0, 300);
  const e = new Error(`Handoff not confirmed (${why}). Tokens on this computer were kept; fix the cause and run handoff again.`);
  e.kept = true; throw e;
}

import { formatReport, runDoctor } from '../ops/doctor.mjs';

export async function doctor({ argv, env, stdout }) {
  const report = await runDoctor({ env });
  stdout.write(argv.includes('--json') ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
  return report.exitCode;
}

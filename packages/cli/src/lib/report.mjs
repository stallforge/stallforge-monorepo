export function report(ctx, result) {
  for (const warning of result.warnings) ctx.out(`warning: ${warning}`);
  for (const error of result.errors) ctx.err(`error: ${error}`);
}

import { writeFileSync } from "node:fs";
import { join } from "node:path";

export function probe(): Record<string, unknown> {
  const home = process.env.HOME ?? "";
  const tmp = process.env.TMPDIR ?? "";
  writeFileSync(join(home, "assay-home-probe.txt"), "x");
  return { home, tmp, same: home === tmp };
}

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const name = "multi-exchange-iceberg-detector-cli";
const dir = mkdtempSync(join(tmpdir(), "iceberg-pack-"));
const run = (cmd, args, cwd = dir) =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", timeout: 120000 });
try {
  const [pack] = JSON.parse(
    run(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", dir],
      process.cwd(),
    ),
  );
  const archive = join(dir, pack.filename);
  const files = run("tar", ["-tzf", archive]).trim().split("\n");
  const allowed =
    /^package\/(?:package\.json|README\.md|LICENSE|dist\/(?:cli|clients|domain|index|journal|markets|orders|output|passive|scan)\.(?:js|d\.ts))$/;
  const sensitive =
    /\/workspace|\/home\/box|-----BEGIN [\w ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|npm_)[\w-]{25,}|(?:AKIA|ASIA)[A-Z0-9]{16}|(?:api[_-]?(?:secret|key)|private[_-]?key|password|passphrase|token)\b["']?\s*[:=]\s*["'][^"'\n]{6,}["']|0x[0-9a-f]{64}\b/i;
  for (const file of files) {
    assert.match(file, allowed);
    const data = run("tar", ["-xOzf", archive, file]);
    assert.ok(!sensitive.test(data), "Sensitive content in " + file);
    if (file === "package/package.json") {
      const pkg = JSON.parse(data);
      for (const hook of ["preinstall", "install", "postinstall"])
        assert.ok(!pkg.scripts[hook]);
    }
  }
  for (const file of ["LICENSE", "README.md", "dist/index.d.ts", "dist/cli.js"])
    assert.ok(files.includes("package/" + file));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  run("npm", [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    archive,
  ]);
  const cli = join(dir, "node_modules", ".bin", name);
  assert.ok(run(cli, ["--help"]).includes("plan-passive"));
  assert.equal(
    JSON.parse(
      run(cli, ["scan", "--symbol", "BTC/USDT", "--fixture", "--json"]),
    ).findings.length,
    20,
  );
  run(process.execPath, [
    "--input-type=module",
    "-e",
    `import { exchanges, scan } from '${name}'; if(exchanges.length!==10||typeof scan!=='function')process.exit(1)`,
  ]);
  writeFileSync(
    join(dir, "check.mts"),
    `import {scan, planPassive, type Report, type Exchange} from '${name}';
 const exchange:Exchange='gateio'
 const result:Report=await scan({symbol:'BTC/USDT',exchanges:[exchange],fixture:true})
 const plan=await planPassive({exchange,symbol:'BTC/USDT',fixture:true,side:'buy',notionalUsd:50})
 if(plan.exchange==='gateio'){ const value:'poc'=plan.payload.time_in_force }
 `,
  );
  run(process.execPath, [
    resolve("node_modules/typescript/bin/tsc"),
    "--strict",
    "--target",
    "ES2023",
    "--module",
    "NodeNext",
    "--noEmit",
    "check.mts",
  ]);
  console.log(
    `Verified ${pack.filename} (${files.length} files), clean install, CLI, ESM and strict TypeScript consumer`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

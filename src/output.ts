import type { Finding, Report } from "./scan.js";

const columns: (keyof Finding)[] = [
  "exchange",
  "symbol",
  "side",
  "price",
  "displayed",
  "executed",
  "prints",
  "ratio",
  "hiddenRatio",
  "refills",
  "absorbedUsd",
  "confidence",
];
export function csvCell(value: string | number | boolean) {
  let text = String(value);
  if (
    typeof value === "string" &&
    /^(?:[\t\r\n]|[\s\p{Cf}]*[=+@\-＝＋＠－])/u.test(text)
  )
    text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}
export function csv({ findings, fixture }: Report) {
  return [
    ["fixture", ...columns].join(","),
    ...findings.map((row) =>
      [fixture, ...columns.map((key) => row[key])].map(csvCell).join(","),
    ),
  ].join("\r\n");
}
export function table({ findings, fixture }: Report) {
  const rows = [
    columns,
    ...findings.map((row) =>
      columns.map((key) => {
        const value = row[key];
        return typeof value === "number"
          ? String(Number(value.toPrecision(10)))
          : value;
      }),
    ),
  ];
  const widths = columns.map((_, i) =>
    Math.max(...rows.map((row) => row[i]!.length)),
  );
  const lines = rows.map((row) =>
    row
      .map((cell, i) => cell.padEnd(widths[i]!))
      .join("  ")
      .trimEnd(),
  );
  if (!findings.length) lines.push("No qualifying levels");
  if (fixture) lines.unshift("Fixture data");
  return lines.join("\n");
}

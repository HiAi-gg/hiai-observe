/**
 * Regenerate src/ingestion/otlp-proto-schema.json from the official OTLP
 * definitions. Usage: bun run scripts/update-otlp-schema.ts v1.12.0
 */
import protobuf from "protobufjs";

const tag = process.argv[2];
if (!tag) throw new Error("Usage: bun run scripts/update-otlp-schema.ts <opentelemetry-proto tag>");

const root = new protobuf.Root();
for (const name of ["common", "resource", "trace", "metrics", "logs"]) {
  const url = `https://raw.githubusercontent.com/open-telemetry/opentelemetry-proto/${tag}/opentelemetry/proto/${name}/v1/${name}.proto`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  protobuf.parse(await response.text(), root);
}
root.resolveAll();
await Bun.write(
  new URL("../src/ingestion/otlp-proto-schema.json", import.meta.url),
  `${JSON.stringify(root.toJSON(), null, 2)}\n`,
);

import { expect, it, vi } from "vitest";
import { reader } from "../../scripts/docker-reader.js";

const project = "abcdefghijkl";
const peer = "172.21.1.5";
const id = "a".repeat(64);
const row = {
  Id: id,
  Names: [`/app-${project}`],
  Image: `ghcr.io/hiai-gg/hiai-observe@sha256:${id}`,
  State: "running",
  Created: 1000,
  Labels: { private: "never-output" },
  NetworkSettings: { Networks: { [project]: { IPAddress: peer } } },
};
function fixture(rows = [row]) {
  const engine = vi.fn(async (path: string) =>
    path === "/containers/json" ? Response.json(rows) : new Response("sample"),
  );
  const proxy = reader(project, engine);
  const check = (path: string, method = "GET", ip = peer) =>
    proxy(new Request(`http://proxy${path}`, { method, headers: { "X-Forwarded-For": peer } }), ip);
  return { engine, check };
}
it("allows only scoped metadata and suppresses unrelated containers, mounts and labels", async () => {
  const { check } = fixture([
    row,
    { ...row, Id: "b".repeat(64), Image: "postgres:18" },
    { ...row, Id: "c".repeat(64), Names: [`/docker-socket-proxy-${project}`] },
  ]);
  const result = await check("/containers/json");
  const raw = await result.text();
  expect(JSON.parse(raw)).toHaveLength(1);
  expect(raw).not.toContain("never-output");
  expect(raw).not.toContain(peer);
  expect((await check(`/containers/${"b".repeat(64)}/logs`)).status).toBe(404);
});
it("denies missing or ambiguous identity, forwarded peers and unapproved calls", async () => {
  for (const data of [[], [row, row]]) {
    expect((await fixture(data).check("/containers/json")).status).toBe(403);
  }
  const { check, engine } = fixture();
  expect((await check("/_ping", "GET", "127.0.0.1")).status).toBe(200);
  expect((await check("/containers/json", "GET", "172.21.1.4")).status).toBe(403);
  expect((await check("/containers/json", "POST")).status).toBe(405);
  for (const p of [
    "/info",
    "/events",
    "/containers/json?all=1",
    ...[
      "json",
      "archive",
      "export",
      "logs?details=true",
      "logs?follow=1&follow=0",
      "stats?stream=true",
    ].map((x) => `/containers/${id}/${x}`),
  ]) {
    expect((await check(p)).status).toBe(403);
  }
  expect(engine.mock.calls.every((c) => c[0] === "/containers/json")).toBe(true);
});
it("reconstructs fixed read-only requests with bounded log history", async () => {
  const { check, engine } = fixture();
  expect(
    (await check(`/v1.45/containers/${id}/logs?follow=1&stdout=1&stderr=1&timestamps=1&since=0`))
      .status,
  ).toBe(200);
  const path = engine.mock.calls.at(-1)?.[0] ?? "";
  expect(
    path.startsWith(`/containers/${id}/logs?stdout=1&stderr=1&timestamps=1&follow=1&since=`),
  ).toBe(true);
  expect(Number(path.split("since=")[1])).toBeGreaterThanOrEqual(
    Math.floor(Date.now() / 1000) - 301,
  );
  expect((await check(`/containers/${id}/stats?stream=false`)).status).toBe(200);
  expect(engine.mock.calls.at(-1)?.[0]).toBe(`/containers/${id}/stats?stream=false`);
});

it("keeps the one-line operator check distinct from streaming", async () => {
  const { check } = fixture();
  const logs = `/containers/${id}/logs`;
  expect((await check(logs)).status).toBe(403);
  expect((await check(`${logs}?stdout=1&stderr=1&tail=1`)).status).toBe(200);
  expect((await check(`${logs}?stdout=1&stderr=1&tail=1&details=1`)).status).toBe(403);
  expect(
    (await check(`${logs}?stdout=1&stderr=1&follow=1&timestamps=1&since=0&since=1`)).status,
  ).toBe(403);
});

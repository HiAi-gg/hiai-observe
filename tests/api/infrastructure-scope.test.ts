import { beforeEach, describe, expect, it, vi } from "vitest";

const scope = vi.fn();
const store = {
  getContainerLogCounts: vi.fn(async () => new Map()),
  getContainerStatsByContainer: vi.fn(async () => []),
  getGpuStatsHistory: vi.fn(async () => []),
  getHostStatsHistory: vi.fn(async () => []),
  getLatestContainerStats: vi.fn(async () => []),
  getLatestGpuStats: vi.fn(async () => []),
  getLatestHostStats: vi.fn(async () => null),
  listHosts: vi.fn(async () => []),
};
vi.mock("../../src/store/infra.js", () => store);
vi.mock("../../src/lib/project-scope.js", () => ({
  applyScope: scope,
  isScope: (value: object) => !("error" in value),
}));

const { infrastructureRoutes } = await import("../../src/api/infrastructure.js");
const get = (path: string) =>
  infrastructureRoutes.handle(new Request(`http://localhost/api/infrastructure${path}`));

describe("infrastructure host selection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    scope.mockResolvedValue({ projectId: "p1", admin: false });
  });

  it("lists only the server's host and the project's own hosts for a project key", async () => {
    await get("/hosts");
    expect(store.listHosts).toHaveBeenCalledWith({ hostId: undefined, projectId: "p1" });
  });

  it("cannot name another project's host", async () => {
    await get("/host?hostId=p2:web");
    expect(store.getLatestHostStats).toHaveBeenCalledWith({
      hostId: "p1:p2:web",
      projectId: "p1",
    });
  });

  it("accepts a bare host name", async () => {
    await get("/gpu?hostId=gpu-1");
    expect(store.getLatestGpuStats).toHaveBeenCalledWith({ hostId: "p1:gpu-1", projectId: "p1" });
  });

  it("lets an admin read any host", async () => {
    scope.mockResolvedValue({ projectId: undefined, admin: true });
    await get("/host?hostId=p2:web");
    expect(store.getLatestHostStats).toHaveBeenCalledWith({ hostId: "p2:web" });
  });

  it("draws history for one host at a time", async () => {
    await get("/host/history");
    expect(store.getHostStatsHistory).toHaveBeenCalledWith(expect.any(Date), expect.any(Date), {
      hostId: "local",
      projectId: "p1",
    });
  });
});

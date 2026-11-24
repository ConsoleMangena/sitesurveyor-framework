import { beforeEach, describe, expect, it, vi } from "vitest";

import { deleteJob } from "./jobs.ts";
import { supabase } from "../supabase/client.ts";
import { getLocalDatabase } from "../localDb/db.ts";

vi.mock("../supabase/client.ts", () => ({
  supabase: {
    from: vi.fn(),
    rpc: vi.fn(),
    storage: { from: vi.fn() },
  },
}));
vi.mock("../auth/session.ts", () => ({
  getCurrentSession: vi.fn(async () => ({ user: { id: "member-id" } })),
}));
vi.mock("../localDb/db.ts", () => ({ getLocalDatabase: vi.fn(), isUuid: vi.fn(() => true) }));
vi.mock("../localDb/sync.ts", () => ({ startWorkspaceSync: vi.fn() }));

const jobId = "22222222-2222-4222-8222-222222222222";
const workspaceId = "11111111-1111-4111-8111-111111111111";
const runId = "33333333-3333-4333-8333-333333333333";
const localRemove = vi.fn();
const bucket = { list: vi.fn(), remove: vi.fn() };
const fromMock = vi.mocked(supabase.from);
const rpcMock = vi.mocked((supabase as unknown as {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{
    data: unknown;
    error: { message: string } | null;
  }>;
}).rpc);

function query(result: unknown, error: { message: string } | null = null) {
  const chain = {
    select: vi.fn(),
    eq: vi.fn(),
    or: vi.fn(),
    in: vi.fn(),
    maybeSingle: vi.fn(async () => ({ data: result, error })),
    then: (resolve: (value: unknown) => unknown) => resolve({ data: result, error }),
  };
  chain.select.mockReturnValue(chain);
  chain.eq.mockReturnValue(chain);
  chain.or.mockReturnValue(chain);
  chain.in.mockReturnValue(chain);
  return chain;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(supabase.storage.from).mockReturnValue(bucket as never);
  vi.mocked(getLocalDatabase).mockResolvedValue({
    jobs: { findOne: vi.fn(() => ({ exec: vi.fn(async () => ({ remove: localRemove })) })) },
  } as never);
  fromMock.mockImplementation((table: string) => {
    if (table === "jobs") {
      return query({ workspace_id: workspaceId, title: "Test job" }) as never;
    }
    if (table === "survey_runs") return query([{ id: runId }]) as never;
    if (table === "survey_deliverables") {
      return query([{ storage_path: `${workspaceId}/${runId}/report.pdf` }]) as never;
    }
    throw new Error(`Unexpected table: ${table}`);
  });
  bucket.list.mockResolvedValue({
    data: [{ name: "unindexed.tif", id: "file-id" }],
    error: null,
  });
  bucket.remove.mockResolvedValue({
    data: [{ name: "report.pdf" }, { name: "unindexed.tif" }],
    error: null,
  });
  rpcMock.mockResolvedValue({ data: null, error: null });
});

describe("deleteJob", () => {
  it("cleans storage before atomically deleting the job and local copy", async () => {
    await deleteJob(jobId);

    expect(bucket.remove).toHaveBeenCalledWith([
      `${workspaceId}/${runId}/report.pdf`,
      `${workspaceId}/${runId}/unindexed.tif`,
    ]);
    expect(rpcMock).toHaveBeenCalledWith("delete_job_transaction", {
      p_workspace_id: workspaceId,
      p_job_id: jobId,
      p_job_title: "Test job",
    });
    expect(bucket.remove.mock.invocationCallOrder[0]).toBeLessThan(
      rpcMock.mock.invocationCallOrder[0]!,
    );
    expect(rpcMock.mock.invocationCallOrder[0]).toBeLessThan(
      localRemove.mock.invocationCallOrder[0]!,
    );
  });

  it("stops before database deletion when storage cleanup fails", async () => {
    const error = { message: "storage unavailable" };
    bucket.list.mockResolvedValue({ data: null, error });

    await expect(deleteJob(jobId)).rejects.toBe(error);
    expect(rpcMock).not.toHaveBeenCalled();
    expect(localRemove).not.toHaveBeenCalled();
  });

  it("propagates database deletion failures without removing the local copy", async () => {
    const error = { message: "not authorised" };
    rpcMock.mockResolvedValue({ data: null, error });

    await expect(deleteJob(jobId)).rejects.toBe(error);
    expect(localRemove).not.toHaveBeenCalled();
  });

  it("uses the authoritative workspace and never deletes a missing job silently", async () => {
    fromMock.mockImplementation((table: string) =>
      table === "jobs" ? query(null) as never : query([]) as never,
    );

    await expect(deleteJob(jobId)).rejects.toThrow("Job not found");
    expect(bucket.remove).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import SecondFactorGate from "./SecondFactorGate.tsx";
import {
  assuranceState,
  challengePhoneFactor,
  verifyPhoneFactor,
  verifiedPhoneFactor,
} from "../../lib/auth/phone-factor.ts";

vi.mock("../../lib/auth/phone-factor.ts", () => ({
  assuranceState: vi.fn(),
  verifiedPhoneFactor: vi.fn(),
  challengePhoneFactor: vi.fn(),
  verifyPhoneFactor: vi.fn(),
}));

vi.mock("../../lib/auth/session.ts", () => ({
  signOut: vi.fn().mockResolvedValue(undefined),
}));

const mocked = {
  assurance: vi.mocked(assuranceState),
  factor: vi.mocked(verifiedPhoneFactor),
  challenge: vi.mocked(challengePhoneFactor),
  verify: vi.mocked(verifyPhoneFactor),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocked.factor.mockResolvedValue({ id: "factor-1", phone: "+263771234567", verified: true });
  mocked.challenge.mockResolvedValue("challenge-1");
  mocked.verify.mockResolvedValue(undefined);
});

describe("SecondFactorGate", () => {
  it("stays out of the way when the session owes no code", async () => {
    mocked.assurance.mockResolvedValue({
      currentLevel: "aal1",
      nextLevel: "aal1",
      needsStepUp: false,
    });

    render(
      <SecondFactorGate>
        <p>workspace</p>
      </SecondFactorGate>,
    );

    expect(await screen.findByText("workspace")).toBeInTheDocument();
    expect(mocked.challenge).not.toHaveBeenCalled();
  });

  it("asks for the code before anything renders, then gets out of the way", async () => {
    mocked.assurance.mockResolvedValue({
      currentLevel: "aal1",
      nextLevel: "aal2",
      needsStepUp: true,
    });
    const user = userEvent.setup();
    render(
      <SecondFactorGate>
        <p>workspace</p>
      </SecondFactorGate>,
    );

    expect(await screen.findByText(/one more step/i)).toBeInTheDocument();
    expect(screen.queryByText("workspace")).not.toBeInTheDocument();
    expect(mocked.challenge).toHaveBeenCalledWith("factor-1");

    await user.type(screen.getByLabelText(/code/i), "123456");
    await user.click(screen.getByRole("button", { name: /verify and continue/i }));

    expect(mocked.verify).toHaveBeenCalledWith({
      factorId: "factor-1",
      challengeId: "challenge-1",
      code: "123456",
    });
    expect(await screen.findByText("workspace")).toBeInTheDocument();
  });

  it("has nothing to ask for when the account never enrolled a phone", async () => {
    mocked.assurance.mockResolvedValue({
      currentLevel: "aal1",
      nextLevel: "aal1",
      needsStepUp: false,
    });
    mocked.factor.mockResolvedValue(null);

    render(
      <SecondFactorGate>
        <p>workspace</p>
      </SecondFactorGate>,
    );
    expect(await screen.findByText("workspace")).toBeInTheDocument();
  });

  it("keeps the app usable when the check itself fails, rather than locking the account out", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mocked.assurance.mockRejectedValue(new Error("network down"));

    render(
      <SecondFactorGate>
        <p>workspace</p>
      </SecondFactorGate>,
    );

    expect(await screen.findByText("workspace")).toBeInTheDocument();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("reports a rejected code and keeps asking", async () => {
    mocked.assurance.mockResolvedValue({
      currentLevel: "aal1",
      nextLevel: "aal2",
      needsStepUp: true,
    });
    mocked.verify.mockRejectedValue(new Error("Invalid TOTP code entered"));
    const user = userEvent.setup();
    render(
      <SecondFactorGate>
        <p>workspace</p>
      </SecondFactorGate>,
    );

    await user.type(await screen.findByLabelText(/code/i), "000000");
    await user.click(screen.getByRole("button", { name: /verify and continue/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid TOTP code entered");
    await waitFor(() => expect(screen.queryByText("workspace")).not.toBeInTheDocument());
  });
});

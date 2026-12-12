import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import PhoneTwoFactor from "./PhoneTwoFactor.tsx";
import {
  enrolPhoneFactor,
  listPhoneFactors,
  removePhoneFactor,
  verifyPhoneFactor,
} from "../../lib/auth/phone-factor.ts";

vi.mock("../../lib/auth/phone-factor.ts", () => ({
  listPhoneFactors: vi.fn(),
  enrolPhoneFactor: vi.fn(),
  verifyPhoneFactor: vi.fn(),
  removePhoneFactor: vi.fn(),
}));

const mocked = {
  list: vi.mocked(listPhoneFactors),
  enrol: vi.mocked(enrolPhoneFactor),
  verify: vi.mocked(verifyPhoneFactor),
  remove: vi.mocked(removePhoneFactor),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocked.list.mockResolvedValue([]);
  mocked.verify.mockResolvedValue(undefined);
  mocked.remove.mockResolvedValue(undefined);
});

describe("PhoneTwoFactor", () => {
  it("enrols a number end to end: number, code, then the factor is on", async () => {
    mocked.enrol.mockResolvedValue({ factorId: "factor-1", challengeId: "challenge-1" });
    const user = userEvent.setup();
    const { rerender } = render(<PhoneTwoFactor />);

    expect(await screen.findByLabelText(/phone number/i)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/phone number/i), "+263 77 123 4567");
    await user.click(screen.getByRole("button", { name: /send code/i }));

    expect(mocked.enrol).toHaveBeenCalledWith("+263 77 123 4567");
    expect(await screen.findByText(/we texted a code/i)).toBeInTheDocument();

    // The factor is verified, so the next read of the account shows it as on.
    mocked.list.mockResolvedValue([
      { id: "factor-1", phone: "+263771234567", verified: true },
    ]);
    await user.type(screen.getByLabelText(/code from the message/i), "123456");
    await user.click(screen.getByRole("button", { name: /turn on/i }));

    expect(mocked.verify).toHaveBeenCalledWith({
      factorId: "factor-1",
      challengeId: "challenge-1",
      code: "123456",
    });
    rerender(<PhoneTwoFactor />);
    expect(await screen.findByText("+263771234567")).toBeInTheDocument();
    expect(screen.getByText("On")).toBeInTheDocument();
  });

  it("says a rejected code was rejected, and keeps the form open", async () => {
    mocked.enrol.mockResolvedValue({ factorId: "factor-1", challengeId: "challenge-1" });
    mocked.verify.mockRejectedValue(new Error("Invalid TOTP code entered"));
    const user = userEvent.setup();
    render(<PhoneTwoFactor />);

    await user.type(await screen.findByLabelText(/phone number/i), "+263771234567");
    await user.click(screen.getByRole("button", { name: /send code/i }));
    await user.type(await screen.findByLabelText(/code from the message/i), "000000");
    await user.click(screen.getByRole("button", { name: /turn on/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid TOTP code entered");
    expect(screen.getByLabelText(/code from the message/i)).toBeInTheDocument();
  });

  it("asks before removing the factor, and removal only costs the second step", async () => {
    mocked.list.mockResolvedValue([
      { id: "factor-1", phone: "+263771234567", verified: true },
    ]);
    const user = userEvent.setup();
    const { rerender } = render(<PhoneTwoFactor />);

    expect(await screen.findByText("+263771234567")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^remove$/i }));
    expect(mocked.remove).not.toHaveBeenCalled();

    mocked.list.mockResolvedValue([]);
    await user.click(screen.getByRole("button", { name: /remove it/i }));

    await waitFor(() => expect(mocked.remove).toHaveBeenCalledWith("factor-1"));
    rerender(<PhoneTwoFactor />);
    expect(await screen.findByLabelText(/phone number/i)).toBeInTheDocument();
  });

  it("reports a factor it could not read instead of showing an empty card", async () => {
    mocked.list.mockRejectedValue(new Error("Auth is unreachable."));
    render(<PhoneTwoFactor />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Auth is unreachable.");
  });
});

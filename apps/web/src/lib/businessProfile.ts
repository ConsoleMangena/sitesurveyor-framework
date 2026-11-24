import { useCallback, useEffect, useState } from "react";

export type PaperSize = "A4" | "Letter";

export interface BusinessProfile {
  name: string;
  address: string;
  taxNumber: string;
  phone: string;
  email: string;
  website: string;
  /** ISO 4217 currency code used on printed quotes and invoices. */
  currency: string;
  /** VAT percentage applied on printed documents (0 = VAT exempt). */
  vatRate: number;
  /** Paper size of the print export. */
  paperSize: PaperSize;
  /** Bank details printed on invoices when set. */
  bankName: string;
  bankAccountName: string;
  bankAccountNumber: string;
  bankBranch: string;
}

const STORAGE_KEY = "sitesurveyor-business-profile";

const DEFAULT_PROFILE: BusinessProfile = {
  name: "",
  address: "",
  taxNumber: "",
  phone: "",
  email: "",
  website: "",
  currency: "USD",
  vatRate: 15,
  paperSize: "A4",
  bankName: "",
  bankAccountName: "",
  bankAccountNumber: "",
  bankBranch: "",
};

export function loadBusinessProfile(): BusinessProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PROFILE;
    const parsed = JSON.parse(raw) as Partial<BusinessProfile>;
    const merged = { ...DEFAULT_PROFILE, ...parsed };
    // Sanitise the numeric/enum fields so a hand-edited storage entry cannot
    // break the print export.
    merged.currency = /^[A-Za-z]{3}$/.test(merged.currency) ? merged.currency.toUpperCase() : DEFAULT_PROFILE.currency;
    merged.vatRate = Number.isFinite(merged.vatRate) ? Math.min(100, Math.max(0, merged.vatRate)) : DEFAULT_PROFILE.vatRate;
    merged.paperSize = merged.paperSize === "Letter" ? "Letter" : "A4";
    return merged;
  } catch {
    return DEFAULT_PROFILE;
  }
}

export function saveBusinessProfile(profile: BusinessProfile): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // ignore storage errors
  }
}

export function useBusinessProfile() {
  const [profile, setProfileState] = useState<BusinessProfile>(loadBusinessProfile);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setProfileState(loadBusinessProfile());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const setProfile = useCallback((next: BusinessProfile | ((prev: BusinessProfile) => BusinessProfile)) => {
    setProfileState((prev) => {
      const updated = typeof next === "function" ? next(prev) : next;
      saveBusinessProfile(updated);
      return updated;
    });
  }, []);

  return { profile, setProfile };
}

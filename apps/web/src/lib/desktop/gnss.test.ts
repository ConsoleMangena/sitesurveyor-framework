import { describe, expect, it } from "vitest";

import { parseGga, parseNmea, parseNmeaCoord, parseRmc } from "./gnss.ts";

describe("NMEA parsing", () => {
  it("parses a coordinate pair", () => {
    expect(parseNmeaCoord("4517.2345", "N")).toBeCloseTo(45.28724166, 5);
    expect(parseNmeaCoord("00833.1234", "E")).toBeCloseTo(8.55205666, 5);
    expect(parseNmeaCoord("4517.2345", "S")).toBeCloseTo(-45.28724166, 5);
    expect(parseNmeaCoord("", "N")).toBeNull();
  });

  it("parses a GGA fix with HDOP-derived accuracy", () => {
    // $GNGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47
    const fix = parseGga("$GNGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47", 1000);
    expect(fix).not.toBeNull();
    expect(fix!.lat).toBeCloseTo(48.1173, 3);
    expect(fix!.lng).toBeCloseTo(11.516666, 3);
    expect(fix!.accuracy).toBe(5); // hdop 0.9 * 5
    expect(fix!.source).toBe("gnss");
    expect(fix!.takenAt).toBe(1000);
  });

  it("returns null for a GGA sentence without a fix", () => {
    expect(parseGga("$GNGGA,123519,,,,,0,00,,,M,,M,,*66")).toBeNull();
  });

  it("parses an RMC sentence only when status is valid", () => {
    expect(parseRmc("$GPRMC,123519,A,4807.038,N,01131.000,E,022.4,084.4,230394,003.1,W*6A")).not.toBeNull();
    expect(parseRmc("$GPRMC,123519,V,4807.038,N,01131.000,E,022.4,084.4,230394,003.1,W*6A")).toBeNull();
  });

  it("dispatches by sentence type", () => {
    expect(parseNmea("$GNGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47")).not.toBeNull();
    expect(parseNmea("$GPRMC,123519,A,4807.038,N,01131.000,E,022.4,084.4,230394,003.1,W*6A")).not.toBeNull();
    expect(parseNmea("$GPVTG,054.7,T,034.4,M,005.5,N,010.2,K*48")).toBeNull();
  });

  it("rejects out-of-range coordinates", () => {
    expect(parseGga("$GNGGA,123519,9907.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47")).toBeNull();
  });
});

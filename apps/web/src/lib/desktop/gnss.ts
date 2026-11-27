/**
 * External GNSS receiver support for the desktop shell.
 *
 * Browser geolocation on a laptop is Wi-Fi/IP based and can be kilometres
 * off — useless for a surveyor. The desktop app can instead read NMEA sentences
 * from a serial or Bluetooth GNSS rover and use that fix. Pure parsing lives
 * here so it is unit-testable; the serial port itself is only touched in Tauri.
 */

import { isTauri, loadSerial } from "./tauri.ts";

export interface GnssFix {
  lat: number;
  lng: number;
  /** HDOP-derived accuracy estimate in meters (null when unknown). */
  accuracy: number | null;
  takenAt: number;
  source: "gnss";
}

/** Parse an NMEA latitude/longitude pair ("4517.2345,N" / "00833.1234,E"). */
export function parseNmeaCoord(value: string, hemisphere: string): number | null {
  if (!value || !hemisphere) return null;
  const raw = Number(value);
  if (!Number.isFinite(raw)) return null;
  const deg = Math.floor(raw / 100);
  const min = raw - deg * 100;
  const decimal = deg + min / 60;
  if (!Number.isFinite(decimal)) return null;
  const sign = hemisphere === "S" || hemisphere === "W" ? -1 : 1;
  return sign * decimal;
}

/** Parse a $GxGGA sentence into a fix, or null when it carries no fix. */
export function parseGga(sentence: string, now = Date.now()): GnssFix | null {
  const parts = sentence.trim().split(",");
  // $GNGGA/$GPGGA: time, lat, NS, lon, EW, fixQuality, sats, hdop, ...
  if (parts.length < 10 || !/^\$[A-Z]{2}GGA$/.test(parts[0])) return null;
  if (parts[6] === "0") return null; // no fix
  const lat = parseNmeaCoord(parts[2], parts[3]);
  const lng = parseNmeaCoord(parts[4], parts[5]);
  if (lat === null || lng === null) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const hdop = Number(parts[8]);
  return {
    lat,
    lng,
    accuracy: Number.isFinite(hdop) && hdop > 0 ? Math.round(hdop * 5) : null,
    takenAt: now,
    source: "gnss",
  };
}

/** Parse a $GxRMC sentence (status A = valid). */
export function parseRmc(sentence: string, now = Date.now()): GnssFix | null {
  const parts = sentence.trim().split(",");
  if (parts.length < 10 || !/^\$[A-Z]{2}RMC$/.test(parts[0])) return null;
  if (parts[2] !== "A") return null;
  const lat = parseNmeaCoord(parts[3], parts[4]);
  const lng = parseNmeaCoord(parts[5], parts[6]);
  if (lat === null || lng === null) return null;
  return { lat, lng, accuracy: null, takenAt: now, source: "gnss" };
}

/** Parse any supported NMEA sentence. */
export function parseNmea(sentence: string, now = Date.now()): GnssFix | null {
  if (sentence.includes("GGA")) return parseGga(sentence, now);
  if (sentence.includes("RMC")) return parseRmc(sentence, now);
  return null;
}

let activePort: { read(timeout?: number, size?: number): Promise<string>; close(): Promise<void> } | null = null;

async function openGnssPort(serial: typeof import("tauri-plugin-serialport-api"), path: string, baudRate = 9600) {
  const port = new serial.Serialport({ path, baudRate, timeout: 500, size: 256 });
  await port.open();
  return port;
}

/**
 * Connect to a GNSS receiver (first available serial port by default) and read
 * one NMEA fix from it, or null when no receiver is attached. Desktop only.
 */
export async function readGnssFix(portPath?: string): Promise<GnssFix | null> {
  if (!isTauri()) return null;
  try {
    const serial = await loadSerial();
    let port = activePort;
    if (!port) {
      const ports = await serial.availablePorts();
      const chosen = portPath ?? Object.keys(ports)[0];
      if (!chosen) return null;
      port = await openGnssPort(serial, chosen);
      activePort = port;
    }
    const chunk = await port.read(1500, 512);
    const line = chunk
      .split(String.fromCharCode(10))
      .map((part) => part.split(String.fromCharCode(13)).join(""))
      .find((part) => part.startsWith("$"));
    return line ? parseNmea(line) : null;
  } catch {
    activePort = null;
    return null;
  }
}
